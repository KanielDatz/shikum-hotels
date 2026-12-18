/**
 * Vercel Serverless Function: GET /api/google-ratings
 * Returns { ratings: { [hotelId]: { rating, count } } } for every hotel, so
 * the list can show Google ratings without opening each hotel.
 * Cached for a week on the CDN to keep Places API cost low.
 */

const { lookupGooglePlace, cleanKey } = require("./external-reviews");

const WEEK_CACHE = "public, s-maxage=604800, stale-while-revalidate=604800";
const SHORT_CACHE = "public, s-maxage=60";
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
    const key = cleanKey(env.GOOGLE_PLACES_API_KEY);
    const ratings = {};
    if (key) {
      await mapLimit(list, CONCURRENCY, async (hotel) => {
        try {
          const place = await lookupGooglePlace({ hotel, key, fetchImpl, fields: ["rating", "userRatingCount"] });
          if (place && typeof place.rating === "number") {
            ratings[hotel.id] = { rating: place.rating, count: place.userRatingCount || 0 };
          }
        } catch (err) {
          console.warn(`google-ratings: hotel ${hotel.id} failed:`, err && err.message);
        }
      });
    }
    res.setHeader("Cache-Control", Object.keys(ratings).length ? WEEK_CACHE : SHORT_CACHE);
    return res.status(200).json({ ratings });
  };
}

const defaultHandler = (req, res) => createGoogleRatingsHandler()(req, res);
module.exports = defaultHandler;
module.exports.createGoogleRatingsHandler = createGoogleRatingsHandler;
