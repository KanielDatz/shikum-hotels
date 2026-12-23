/**
 * Vercel Serverless Function: POST /api/verify-member
 *
 * Zero-PHI community member verification gatekeeper:
 * - NEVER requests or accepts disability cards, Israeli IDs, or medical documents.
 * - Verifies the user's Firebase Auth ID token.
 * - Validates the closed-group community invite code (codes are managed in the admin panel) + community screening answer.
 * - Writes `verified: true` to `users/{uid}` in Firestore using Firebase Admin SDK.
 */

const { getFirebaseAdmin, parseBody, authenticate } = require("./_lib/firebase");
const { findActiveCode, anyActiveCode } = require("./_lib/codes");

const DEFAULT_SCREENING_ANSWERS = [
  "אשת טורס",
  "אשת",
  "השטיח המעופף",
  "השטיח",
  "eshet",
  "flying carpet",
];

function normalizeText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/['"״׳\-_.,!?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isScreeningAnswerValid(answer, env = process.env) {
  const norm = normalizeText(answer);
  if (!norm) return false;
  const accepted = (env.COMMUNITY_SCREENING_ANSWERS || DEFAULT_SCREENING_ANSWERS.join(","))
    .split(",")
    .map((s) => normalizeText(s))
    .filter(Boolean);
  return accepted.some((kw) => norm === kw || norm.includes(kw));
}

const MAX_ATTEMPTS = 10;
const ATTEMPT_WINDOW_MS = 60 * 60 * 1000;

/** Counts a failed attempt in verify_attempts/{uid} (server-only collection). */
async function recordFailedAttempt(ref, attempts, now) {
  await ref.set({ count: attempts.count + 1, windowStart: attempts.windowStart || now });
}

async function loadAttempts(ref, now) {
  const snap = await ref.get();
  const d = (snap.exists && snap.data()) || {};
  if (!d.windowStart || now - d.windowStart > ATTEMPT_WINDOW_MS) return { count: 0, windowStart: 0 };
  return { count: Number(d.count) || 0, windowStart: d.windowStart };
}

function createVerifyHandler({ getAdmin = getFirebaseAdmin, env = process.env } = {}) {
  return async function verifyMemberHandler(req, res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }

    // Sign-in is checked first, so the invite code cannot be guessed anonymously.
    const ctx = await authenticate(req, res, getAdmin, env);
    if (!ctx) return;
    const { admin, db, uid, decoded } = ctx;

    const body = parseBody(req);
    if (!body) return res.status(400).json({ error: "בקשה לא תקינה (JSON)." });
    const inviteCode = String(body.inviteCode || "").trim();
    const screeningAnswer = String(body.screeningAnswer || "").trim();

    if (!inviteCode || !screeningAnswer) {
      return res.status(400).json({
        error: "נא למלא גם את קוד ההזמנה הקהילתי וגם את התשובה לשאלת הסינון.",
      });
    }

    const now = Date.now();
    const attemptsRef = db.collection("verify_attempts").doc(uid);
    const attempts = await loadAttempts(attemptsRef, now);
    if (attempts.count >= MAX_ATTEMPTS) {
      return res.status(429).json({ error: "יותר מדי ניסיונות אימות. נסו שוב בעוד שעה." });
    }

    const matchedCode = await findActiveCode(db, inviteCode, env);
    if (!matchedCode && !(await anyActiveCode(db, env))) {
      return res.status(503).json({ error: "עדיין לא הוגדר קוד הזמנה קהילתי. פנו למנהלי האתר." });
    }
    if (!matchedCode) {
      await recordFailedAttempt(attemptsRef, attempts, now);
      return res.status(403).json({
        error: "קוד ההזמנה הקהילתי אינו תקין. ניתן לקבל קוד עדכני בקבוצות הזכאים הסגורות.",
      });
    }

    if (!isScreeningAnswerValid(screeningAnswer, env)) {
      await recordFailedAttempt(attemptsRef, attempts, now);
      return res.status(403).json({
        error: "התשובה לשאלת הסינון הקהילתית אינה תואמת. נסו שוב.",
      });
    }

    const { FieldValue } = admin.firestore;
    const userRef = db.collection("users").doc(uid);
    await db.runTransaction(async (tx) => {
      const user = await tx.get(userRef);
      const alreadyVerified = user.exists && user.data().verified === true;
      tx.set(
        userRef,
        {
          verified: true,
          displayName: decoded.name || "",
          verifiedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      // Counted per community only; the member's own record never says which code was used.
      if (!alreadyVerified) {
        tx.set(db.collection("community_codes").doc(matchedCode), { joins: FieldValue.increment(1) }, { merge: true });
      }
    });

    return res.status(200).json({
      verified: true,
      uid,
      message: "האימות הקהילתי הושלם בהצלחה! כעת ניתן לפרסם ביקורות ותמונות.",
    });
  };
}

const handler = createVerifyHandler();
handler.createVerifyHandler = createVerifyHandler;
handler.isScreeningAnswerValid = isScreeningAnswerValid;
module.exports = handler;
