/**
 * Vercel Serverless Function: POST /api/verify-member
 *
 * Zero-PHI community member verification gatekeeper:
 * - NEVER requests or accepts disability cards, Israeli IDs, or medical documents.
 * - Verifies the user's Firebase Auth ID token.
 * - Validates the closed-group community invite code (timing-safe) + community screening answer.
 * - Writes `verified: true` to `users/{uid}` in Firestore using Firebase Admin SDK.
 */

const crypto = require("crypto");
const { getFirebaseAdmin, parseBody, authenticate } = require("./_lib/firebase");

const DEFAULT_SCREENING_ANSWERS = [
  "אשת טורס",
  "אשת",
  "השטיח המעופף",
  "השטיח",
  "eshet",
  "flying carpet",
];

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a), "utf8");
  const bufB = Buffer.from(String(b), "utf8");
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison to keep timing uniform
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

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

    const expectedCode = String(env.COMMUNITY_INVITE_CODE || "").trim();
    if (!expectedCode) {
      return res.status(503).json({
        error: "מנגנון האימות הקהילתי טרם הוגדר בשרת (חסר COMMUNITY_INVITE_CODE).",
      });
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

    const codeMatches = timingSafeEqualString(
      inviteCode.toLowerCase(),
      expectedCode.toLowerCase()
    );
    if (!codeMatches) {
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

    const FieldValue = admin.firestore.FieldValue;

    await db
      .collection("users")
      .doc(uid)
      .set(
        {
          verified: true,
          displayName: decoded.name || "",
          verifiedAt: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString(),
          updatedAt: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString(),
        },
        { merge: true }
      );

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
handler.timingSafeEqualString = timingSafeEqualString;
module.exports = handler;
