/**
 * Vercel Serverless Function: GET /api/place-photo?name=places/<id>/photos/<ref>[&retry=1]
 *
 * Resolves a Google Places photo to its public googleusercontent URL and
 * redirects there, so the Places API key is never exposed to the browser.
 * Only well-formed Places photo resource names are accepted.
 *
 * Google's photo URLs are short-lived while our redirect is cached for a month,
 * so the page asks again with retry=1 when an image fails to load. That variant
 * is cached for a day only.
 */

const { rejectUnknownParams } = require("./_lib/http");
const { cleanKey, withTimeout } = require("./external-reviews");

const NAME_RE = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;
const CACHE_HEADER = "public, s-maxage=2592000, stale-while-revalidate=2592000";
const RETRY_CACHE_HEADER = "public, s-maxage=86400";
const GONE_CACHE_HEADER = "public, s-maxage=3600";
const PHOTO_WIDTH = 800;

function createPlacePhotoHandler({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (rejectUnknownParams(req, res, ["name", "retry"])) return;
    const retry = req.query && req.query.retry;
    if (retry !== undefined && retry !== "1") return res.status(400).json({ error: "Invalid retry" });
    const name = String((req.query && req.query.name) || "");
    if (!NAME_RE.test(name)) return res.status(400).json({ error: "Invalid photo name" });
    const key = cleanKey(env.GOOGLE_PLACES_API_KEY);
    if (!key) return res.status(503).json({ error: "Photos not configured" });

    try {
      const r = await withTimeout(
        fetchImpl,
        `https://places.googleapis.com/v1/${name}/media?maxWidthPx=${PHOTO_WIDTH}&skipHttpRedirect=true`,
        { headers: { "X-Goog-Api-Key": key } }
      );
      if (r && (r.status === 400 || r.status === 404)) {
        // Expired or unknown photo name: remember it briefly instead of asking Google on every view.
        res.setHeader("Cache-Control", GONE_CACHE_HEADER);
        return res.status(404).json({ error: "Photo not available" });
      }
      if (!r || !r.ok) return res.status(502).json({ error: "Upstream error" });
      const data = await r.json();
      if (!data.photoUri || !/^https:\/\//.test(data.photoUri)) {
        return res.status(502).json({ error: "No photo" });
      }
      res.setHeader("Cache-Control", retry ? RETRY_CACHE_HEADER : CACHE_HEADER);
      res.setHeader("Location", data.photoUri);
      return res.status(302).end();
    } catch (err) {
      return res.status(502).json({ error: "Upstream error" });
    }
  };
}

const defaultHandler = (req, res) => createPlacePhotoHandler()(req, res);
module.exports = defaultHandler;
module.exports.createPlacePhotoHandler = createPlacePhotoHandler;
