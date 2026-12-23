/**
 * Shared server helpers: Firebase Admin init and Bearer ID-token auth.
 * Files under api/_lib are not deployed as Vercel functions.
 */

function parseServiceAccount(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  try {
    if (trimmed.startsWith("{")) return JSON.parse(trimmed);
    return JSON.parse(Buffer.from(trimmed, "base64").toString("utf8"));
  } catch {
    throw new Error("Invalid FIREBASE_SERVICE_ACCOUNT JSON/base64 format");
  }
}

function getFirebaseAdmin(env = process.env) {
  const admin = require("firebase-admin");
  if (!admin.apps.length) {
    const serviceAccount = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT);
    if (!serviceAccount) throw new Error("FIREBASE_SERVICE_ACCOUNT environment variable is not configured");
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  }
  return admin;
}

function parseBody(req) {
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body && typeof body === "object" ? body : {};
}

/**
 * Resolves the caller from the Authorization header and loads users/{uid}.
 * Returns { admin, db, uid, user, decoded } or sends the error response and returns null.
 */
async function authenticate(req, res, getAdmin, env) {
  const header = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  const match = String(header).match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ error: "נדרשת התחברות." });
    return null;
  }
  let admin;
  try {
    admin = getAdmin(env);
  } catch {
    res.status(503).json({ error: "שירות Firebase Admin טרם הוגדר בשרת." });
    return null;
  }
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(match[1].trim());
  } catch {
    res.status(401).json({ error: "פג תוקף ההתחברות. נא להתחבר מחדש." });
    return null;
  }
  const db = admin.firestore();
  const snap = await db.collection("users").doc(decoded.uid).get();
  const user = snap.exists ? snap.data() || {} : {};
  return { admin, db, uid: decoded.uid, user, decoded };
}

function serverTimestamp(admin) {
  const fv = admin.firestore && admin.firestore.FieldValue;
  return fv ? fv.serverTimestamp() : new Date().toISOString();
}

module.exports = { parseServiceAccount, getFirebaseAdmin, parseBody, authenticate, serverTimestamp };
