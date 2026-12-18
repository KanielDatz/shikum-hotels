/**
 * Vercel Serverless Function: POST /api/admin-verify-stay
 * Body: { userId, hotelId, revoke? }
 *
 * Lets an admin (users/{uid}.role == "admin", set manually in the Firebase
 * console) grant or revoke a verified stay for a user at a hotel.
 */

const { getFirebaseAdmin, parseBody, authenticate, serverTimestamp } = require("./_lib/firebase");

function createAdminVerifyHandler({ getAdmin = getFirebaseAdmin, env = process.env, hotels } = {}) {
  const list = hotels || require("../data/hotels.json");
  const ids = new Set(list.map((h) => Number(h.id)));

  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const ctx = await authenticate(req, res, getAdmin, env);
    if (!ctx) return;
    if (ctx.user.role !== "admin") return res.status(403).json({ error: "פעולה זו מותרת למנהלים בלבד." });

    const body = parseBody(req);
    if (!body) return res.status(400).json({ error: "בקשה לא תקינה." });
    const userId = String(body.userId || "");
    const hotelId = Number(body.hotelId);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId) || !ids.has(hotelId)) {
      return res.status(400).json({ error: "משתמש או מלון לא תקינים." });
    }

    const ref = ctx.db.collection("stays").doc(`${userId}_${hotelId}`);
    if (body.revoke) {
      await ref.delete();
      return res.status(200).json({ verified: false });
    }
    await ref.set({ userId, hotelId, method: "admin", grantedBy: ctx.uid, verifiedAt: serverTimestamp(ctx.admin) });
    return res.status(200).json({ verified: true });
  };
}

const defaultHandler = (req, res) => createAdminVerifyHandler()(req, res);
module.exports = defaultHandler;
module.exports.createAdminVerifyHandler = createAdminVerifyHandler;
