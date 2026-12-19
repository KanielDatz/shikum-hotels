/**
 * Vercel Serverless Function: GET /api/place-photo?name=places/<id>/photos/<ref>&w=800
 *
 * Resolves a Google Places photo to its public googleusercontent URL and
 * redirects there, so the Places API key is never exposed to the browser.
 * Only well-formed Places photo resource names are accepted.
 */

const NAME_RE = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;
const CACHE_HEADER = "public, s-maxage=2592000, stale-while-revalidate=2592000";

function createPlacePhotoHandler({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const name = String((req.query && req.query.name) || "");
    if (!NAME_RE.test(name)) return res.status(400).json({ error: "Invalid photo name" });
    const key = String(env.GOOGLE_PLACES_API_KEY || "").trim().replace(/^["']+|["']+$/g, "").trim();
    if (!key) return res.status(503).json({ error: "Photos not configured" });

    const w = Math.min(Math.max(parseInt((req.query && req.query.w) || "800", 10) || 800, 100), 1600);
    try {
      const r = await fetchImpl(
        `https://places.googleapis.com/v1/${name}/media?maxWidthPx=${w}&skipHttpRedirect=true`,
        { headers: { "X-Goog-Api-Key": key } }
      );
      if (!r || !r.ok) return res.status(502).json({ error: "Upstream error" });
      const data = await r.json();
      if (!data.photoUri || !/^https:\/\//.test(data.photoUri)) {
        return res.status(502).json({ error: "No photo" });
      }
      res.setHeader("Cache-Control", CACHE_HEADER);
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
