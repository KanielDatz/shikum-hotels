/**
 * Vercel Serverless Function: GET /api/verified-stays
 * Returns { stays: { "<uid>_<hotelId>": "gps" | "admin" } }, only for stays
 * that have a published review, so pages can show the "verified stay" badge.
 *
 * The stays collection itself is private: a check-in without a review would
 * otherwise tell anyone who is at which hotel, and when.
 */

const { getFirebaseAdmin } = require("./_lib/firebase");
const { rejectUnknownParams } = require("./_lib/http");

function createVerifiedStaysHandler({ getAdmin = getFirebaseAdmin, env = process.env } = {}) {
  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (rejectUnknownParams(req, res)) return;
    try {
      const db = getAdmin(env).firestore();
      const methods = new Map();
      (await db.collection("stays").get()).forEach((d) => methods.set(d.id, (d.data() || {}).method));
      const stays = {};
      if (methods.size) {
        const reviews = await db.getAll(...[...methods.keys()].map((id) => db.collection("reviews").doc(id)));
        reviews.forEach((r) => {
          if (r.exists) stays[r.id] = methods.get(r.id) === "admin" ? "admin" : "gps";
        });
      }
      res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=600");
      return res.status(200).json({ stays });
    } catch (err) {
      console.warn("verified-stays failed:", err && err.message);
      return res.status(503).json({ error: "Unavailable" });
    }
  };
}

const defaultHandler = (req, res) => createVerifiedStaysHandler()(req, res);
module.exports = defaultHandler;
module.exports.createVerifiedStaysHandler = createVerifiedStaysHandler;
