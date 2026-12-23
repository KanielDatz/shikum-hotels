/**
 * Vercel Serverless Function: GET /api/google-ratings
 * Returns { ratings: { [hotelId]: { rating, count } } } for every hotel, so
 * the list can show Google ratings without opening each hotel.
 * Cached for a month on the CDN to keep Places API cost low.
 */

const { rejectUnknownParams } = require("./_lib/http");
const { lookupGooglePlace, cleanKey } = require("./external-reviews");

const MONTH_CACHE = "public, s-maxage=2592000, stale-while-revalidate=2592000";
// Some hotels missing (e.g. daily quota hit): try again tomorrow, not in a month.
const DAY_CACHE = "public, s-maxage=86400, stale-while-revalidate=86400";
const SHORT_CACHE = "public, s-maxage=600";
const CONCURRENCY = 8;

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

function createGoogleRatingsHandler({ env = process.env, fetchImpl = globalThis.fetch, hotels } = {}) {
  const list = hotels || require("../data/hotels.json");
  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (rejectUnknownParams(req, res)) return;
    const key = cleanKey(env.GOOGLE_PLACES_API_KEY);
    const ratings = {};
    let quotaHit = false;
    let failed = false;
    if (key) {
      await mapLimit(list, CONCURRENCY, async (hotel) => {
        if (quotaHit) return; // stop spending requests once Google says the daily quota is used up
        try {
          const place = await lookupGooglePlace({ hotel, key, fetchImpl, fields: ["rating", "userRatingCount"] });
          if (place && typeof place.rating === "number") {
            ratings[hotel.id] = { rating: place.rating, count: place.userRatingCount || 0 };
          }
        } catch (err) {
          failed = true;
          if (/\b429\b/.test(String(err && err.message))) quotaHit = true;
          console.warn(`google-ratings: hotel ${hotel.id} failed:`, err && err.message);
        }
      });
    }
    const found = Object.keys(ratings).length;
    res.setHeader("Cache-Control", found === 0 ? SHORT_CACHE : failed ? DAY_CACHE : MONTH_CACHE);
    return res.status(200).json({ ratings });
  };
}

const defaultHandler = (req, res) => createGoogleRatingsHandler()(req, res);
module.exports = defaultHandler;
module.exports.createGoogleRatingsHandler = createGoogleRatingsHandler;
