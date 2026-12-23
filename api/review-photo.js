/**
 * Vercel Serverless Function: /api/review-photo
 *
 * POST ?hotelId=<id>  body: JPEG bytes (application/octet-stream)  -> { url }
 *   Verified members only, up to 3MB, 20 photos a day per member.
 * DELETE              body: { urls: [...] }
 *   Members delete their own photos, admins any review photo.
 *
 * Photos are kept in Vercel Blob (public store) under review-photos/<uid>/.
 * The page re-encodes every photo before sending it, which drops its metadata (e.g. GPS).
 */

const crypto = require("node:crypto");
const { getFirebaseAdmin, parseBody, authenticate } = require("./_lib/firebase");

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_PER_DAY = 20;
const DAY_MS = 24 * 3600 * 1000;
const MAX_DELETE = 10;
const HOST_RE = /^[a-z0-9]+\.public\.blob\.vercel-storage\.com$/;

/** Counts an upload in photo_uploads/{uid} (server-only collection). False when the daily limit is reached. */
function reserveUpload(db, uid, now) {
  const ref = db.collection("photo_uploads").doc(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    let { count = 0, windowStart = 0 } = (snap.exists && snap.data()) || {};
    if (now - windowStart >= DAY_MS) [count, windowStart] = [0, now];
    if (count >= MAX_PER_DAY) return false;
    tx.set(ref, { count: count + 1, windowStart });
    return true;
  });
}

function mayDelete(value, uid, isAdmin) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const folder = isAdmin ? "/review-photos/" : `/review-photos/${uid}/`;
  return url.protocol === "https:" && HOST_RE.test(url.host) && url.pathname.startsWith(folder);
}

function createReviewPhotoHandler({
  getAdmin = getFirebaseAdmin,
  getBlob = () => require("@vercel/blob"),
  env = process.env,
  hotels,
  now = Date.now,
} = {}) {
  const ids = new Set((hotels || require("../data/hotels.json")).map((h) => String(h.id)));

  async function upload(req, res, ctx) {
    if (ctx.user.verified !== true) return res.status(403).json({ error: "יש להשלים אימות קהילתי לפני העלאת תמונות." });
    const hotelId = String((req.query && req.query.hotelId) || "");
    const data = req.body;
    const isJpeg = Buffer.isBuffer(data) && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    if (!ids.has(hotelId) || !isJpeg) return res.status(400).json({ error: "קובץ התמונה אינו תקין." });
    if (data.length > MAX_BYTES) return res.status(413).json({ error: "התמונה גדולה מדי (עד 3MB)." });
    if (!(await reserveUpload(ctx.db, ctx.uid, now()))) {
      return res.status(429).json({ error: `אפשר להעלות עד ${MAX_PER_DAY} תמונות ביום.` });
    }
    const { url } = await getBlob().put(`review-photos/${ctx.uid}/${hotelId}-${crypto.randomUUID()}.jpg`, data, {
      access: "public",
      contentType: "image/jpeg",
    });
    return res.status(200).json({ url });
  }

  async function remove(req, res, ctx) {
    const urls = (parseBody(req) || {}).urls;
    if (!Array.isArray(urls) || !urls.length || urls.length > MAX_DELETE) return res.status(400).json({ error: "בקשה לא תקינה." });
    const isAdmin = ctx.user.role === "admin";
    if (!urls.every((u) => mayDelete(u, ctx.uid, isAdmin))) return res.status(403).json({ error: "אי אפשר למחוק את התמונה הזו." });
    await getBlob().del(urls);
    return res.status(200).json({ deleted: urls.length });
  }

  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    if (req.method !== "POST" && req.method !== "DELETE") {
      res.setHeader("Allow", "POST, DELETE");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const ctx = await authenticate(req, res, getAdmin, env);
    if (!ctx) return;
    try {
      return await (req.method === "POST" ? upload : remove)(req, res, ctx);
    } catch (err) {
      console.warn("review-photo failed:", err && err.message);
      return res.status(502).json({ error: "אחסון התמונות אינו זמין כרגע." });
    }
  };
}

const defaultHandler = (req, res) => createReviewPhotoHandler()(req, res);
module.exports = defaultHandler;
module.exports.createReviewPhotoHandler = createReviewPhotoHandler;
