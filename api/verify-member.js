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

function parseServiceAccount(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  try {
    if (trimmed.startsWith("{")) {
      return JSON.parse(trimmed);
    }
    const decoded = Buffer.from(trimmed, "base64").toString("utf8");
    return JSON.parse(decoded);
  } catch (err) {
    throw new Error("Invalid FIREBASE_SERVICE_ACCOUNT JSON/base64 format");
  }
}

function getFirebaseAdmin(env = process.env) {
  const admin = require("firebase-admin");
  if (!admin.apps.length) {
    const serviceAccount = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT);
    if (!serviceAccount) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT environment variable is not configured");
    }
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  }
  return admin;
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

    const authHeader = req.headers.authorization || req.headers.Authorization || "";
    const match = String(authHeader).match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ error: "נדרשת התחברות עם חשבון Google לפני אימות." });
    }
    const idToken = match[1].trim();

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: "בקשה לא תקינה (JSON)." });
      }
    }
    const inviteCode = String(body?.inviteCode || "").trim();
    const screeningAnswer = String(body?.screeningAnswer || "").trim();

    if (!inviteCode || !screeningAnswer) {
      return res.status(400).json({
        error: "נא למלא גם את קוד ההזמנה הקהילתי וגם את התשובה לשאלת הסינון.",
      });
    }

    const codeMatches = timingSafeEqualString(
      inviteCode.toLowerCase(),
      expectedCode.toLowerCase()
    );
    if (!codeMatches) {
      return res.status(403).json({
        error: "קוד ההזמנה הקהילתי אינו תקין. ניתן לקבל קוד עדכני בקבוצות הזכאים הסגורות.",
      });
    }

    if (!isScreeningAnswerValid(screeningAnswer, env)) {
      return res.status(403).json({
        error: "התשובה לשאלת הסינון הקהילתית אינה תואמת. נסו שוב.",
      });
    }

    let admin;
    try {
      admin = getAdmin(env);
    } catch (err) {
      return res.status(503).json({
        error: "שירות Firebase Admin טרם הוגדר בשרת (בדקו FIREBASE_SERVICE_ACCOUNT).",
      });
    }

    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(idToken);
    } catch {
      return res.status(401).json({
        error: "פג תוקף ההתחברות או שהאסימון אינו תקין. נא להתחבר מחדש.",
      });
    }

    const uid = decoded.uid;
    const db = admin.firestore();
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

    // Reviews posted before verification were labeled unverified; now that
    // the author is verified, flip them so they enter the community score.
    try {
      const snap = await db.collection("reviews").where("userId", "==", uid).get();
      const batch = db.batch();
      let updated = 0;
      snap.forEach((doc) => {
        if (doc.data().authorVerified !== true) {
          batch.update(doc.ref, { authorVerified: true });
          updated += 1;
        }
      });
      if (updated) await batch.commit();
    } catch (err) {
      console.warn("review authorVerified flip failed", err);
    }

    return res.status(200).json({
      verified: true,
      uid,
      message: "האימות הקהילתי הושלם בהצלחה! הביקורות שלכם מסומנות כמאומתות ונכללות בציון הקהילה.",
    });
  };
}

const handler = createVerifyHandler();
handler.createVerifyHandler = createVerifyHandler;
handler.isScreeningAnswerValid = isScreeningAnswerValid;
handler.timingSafeEqualString = timingSafeEqualString;
module.exports = handler;
