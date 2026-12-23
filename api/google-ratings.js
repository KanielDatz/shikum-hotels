/**
 * Vercel Serverless Function: GET /api/google-ratings
 * Returns { ratings: { [hotelId]: { rating, count } } } for every hotel, so
 * the list can show Google ratings without opening each hotel.
 *
 * Ratings are stored in Firestore for 30 days (_lib/ratings-store.js), and only
 * missing or old ones are searched. Preview deployments never search.
 * Without FIREBASE_SERVICE_ACCOUNT, only the CDN cache limits the searches.
 */

const { getFirebaseAdmin } = require("./_lib/firebase");
const { rejectUnknownParams } = require("./_lib/http");
const { createRatingsStore, RETRY_MS } = require("./_lib/ratings-store");
const { lookupGooglePlace, cleanKey } = require("./external-reviews");

const MONTH_S = 2592000;
const DAY_S = 86400;
const SHORT_S = 600;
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

/** Searches Google for the given hotels. Stops spending requests once the daily quota is used up. */
async function searchRatings({ hotels, key, fetchImpl, at }) {
  const found = {};
  let quotaHit = false;
  let failed = false;
  await mapLimit(hotels, CONCURRENCY, async (hotel) => {
    if (quotaHit) return;
    try {
      const place = await lookupGooglePlace({ hotel, key, fetchImpl, fields: ["rating", "userRatingCount"] });
      const known = place && typeof place.rating === "number";
      found[hotel.id] = { rating: known ? place.rating : null, count: (known && place.userRatingCount) || 0, at };
    } catch (err) {
      failed = true;
      if (err && err.status === 429) quotaHit = true;
      console.warn(`google-ratings: hotel ${hotel.id} failed:`, err && err.message);
    }
  });
  return { found, failed };
}

function openStore(getAdmin, env) {
  try {
    return createRatingsStore(getAdmin(env).firestore());
  } catch (err) {
    console.warn("google-ratings: Firestore not configured:", err && err.message);
    return null;
  }
}

function createGoogleRatingsHandler({
  env = process.env,
  fetchImpl = globalThis.fetch,
  hotels,
  getAdmin = getFirebaseAdmin,
  now = Date.now,
} = {}) {
  const list = hotels || require("../data/hotels.json");

  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (rejectUnknownParams(req, res)) return;

    const send = (entries, maxAge, revalidate) => {
      const ratings = {};
      for (const { id } of list) {
        const e = entries[id];
        if (e && typeof e.rating === "number") ratings[id] = { rating: e.rating, count: e.count };
      }
      res.setHeader("Cache-Control", `public, s-maxage=${maxAge}${revalidate ? `, stale-while-revalidate=${maxAge}` : ""}`);
      return res.status(200).json({ ratings });
    };

    const key = cleanKey(env.GOOGLE_PLACES_API_KEY);
    const canSearch = !!key && !["preview", "development"].includes(env.VERCEL_ENV);
    const search = (batch) => searchRatings({ hotels: batch, key, fetchImpl, at: now() });

    const store = openStore(getAdmin, env);
    if (!store) {
      if (!canSearch) return send({}, SHORT_S);
      const { found, failed } = await search(list);
      if (!Object.values(found).some((e) => e.rating !== null)) return send({}, SHORT_S);
      return send(found, failed ? DAY_S : MONTH_S, true);
    }

    let state;
    try {
      state = await store.claim(list.map((h) => String(h.id)), now(), canSearch);
    } catch (err) {
      console.warn("google-ratings: reading Firestore failed:", err && err.message);
      return send({}, SHORT_S);
    }
    // Reading the store is cheap, so a complete list is cached for a day only.
    if (state.complete) return send(state.ratings, DAY_S, true);
    if (!state.due.length) {
      const wait = state.waitMs ? Math.ceil(state.waitMs / 1000) : SHORT_S;
      return send(state.ratings, Math.max(60, wait));
    }

    const due = new Set(state.due);
    const { found, failed } = await search(list.filter((h) => due.has(String(h.id))));
    const entries = { ...state.ratings, ...found };
    try {
      await store.save(found, now(), failed);
    } catch (err) {
      // Not saved, so the next load would search everything again: hold this answer for a day.
      console.warn("google-ratings: saving failed:", err && err.message);
      return send(entries, DAY_S);
    }
    return failed ? send(entries, RETRY_MS / 1000) : send(entries, DAY_S, true);
  };
}

const defaultHandler = (req, res) => createGoogleRatingsHandler()(req, res);
module.exports = defaultHandler;
module.exports.createGoogleRatingsHandler = createGoogleRatingsHandler;
