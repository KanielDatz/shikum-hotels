/**
 * Vercel Serverless Function: GET /api/external-reviews?id=<hotelId>
 *
 * Aggregates public ratings, review snippets and photos for one hotel from
 * official APIs: Google Places API (New) and TripAdvisor Content API.
 * Booking.com has no public reviews API, so it is returned as a search link.
 * API keys stay server-side. A missing key or upstream failure degrades that
 * source to a search link; the endpoint itself still answers 200.
 */

const CACHE_HEADER = "public, s-maxage=86400, stale-while-revalidate=604800";
// Used when no source returned real data (missing key, upstream error), so a fix shows up quickly.
const SHORT_CACHE_HEADER = "public, s-maxage=60";
const GOOGLE_BASE = "https://places.googleapis.com/v1";
const TA_BASE = "https://api.content.tripadvisor.com/api/v1";
const GOOGLE_FIELDS = [
  "id",
  "displayName",
  "rating",
  "userRatingCount",
  "googleMapsUri",
  "photos",
  "reviews",
  "reviewSummary",
  "editorialSummary",
];
// Newer/optional fields that some projects or regions reject with 400; retried without them.
const OPTIONAL_GOOGLE_FIELDS = new Set(["reviewSummary"]);
const BASIC_GOOGLE_FIELDS = GOOGLE_FIELDS.filter((f) => !OPTIONAL_GOOGLE_FIELDS.has(f));
const MAX_PHOTOS = 6;
const MAX_REVIEWS = 5;
const TIMEOUT_MS = 8000;

function buildSearchQuery(hotel) {
  return String(hotel.name || "")
    .replace(/[()[\]"'״׳,]/g, " ")
    .replace(/[–—-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function searchLinks(hotel) {
  const q = encodeURIComponent(buildSearchQuery(hotel));
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${q}`,
    tripadvisor: `https://www.tripadvisor.com/Search?q=${q}`,
    booking: `https://www.booking.com/searchresults.he.html?ss=${q}`,
  };
}

function withTimeout(fetchImpl, url, opts = {}) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
  return Promise.resolve(fetchImpl(url, ctrl ? { ...opts, signal: ctrl.signal } : opts)).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function getJson(fetchImpl, url, opts) {
  const r = await withTimeout(fetchImpl, url, opts);
  if (!r || !r.ok) {
    let detail = "";
    try {
      const body = await r.json();
      detail = (body && body.error && (body.error.message || body.error.status)) || body.message || "";
    } catch {
      /* non-JSON error body */
    }
    const err = new Error(`Upstream ${r ? r.status : "no response"}${detail ? `: ${detail}` : ""}`);
    err.status = r ? r.status : 0;
    throw err;
  }
  return r.json();
}

// Upstream error text for diagnostics, with anything key-like removed.
function safeDetail(err) {
  return String((err && err.message) || "")
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[key]")
    .replace(/key=[^&\s]+/gi, "key=[key]")
    .slice(0, 300);
}

function normalizeGooglePlace(place, fallbackUrl) {
  const photos = (place.photos || []).slice(0, MAX_PHOTOS).map((p) => {
    const a = (p.authorAttributions || [])[0] || {};
    return {
      src: `/api/place-photo?name=${encodeURIComponent(p.name)}`,
      attribution: a.displayName || "Google Maps",
      attributionUrl: a.uri || "",
    };
  });
  const reviews = (place.reviews || []).slice(0, MAX_REVIEWS).map((r) => ({
    author: (r.authorAttribution && r.authorAttribution.displayName) || "",
    authorUrl: (r.authorAttribution && r.authorAttribution.uri) || "",
    rating: typeof r.rating === "number" ? r.rating : null,
    text: (r.text && r.text.text) || (r.originalText && r.originalText.text) || "",
    date: r.relativePublishTimeDescription || "",
    url: r.googleMapsUri || "",
  }));
  const summary =
    (place.reviewSummary && place.reviewSummary.text && place.reviewSummary.text.text) ||
    (place.editorialSummary && place.editorialSummary.text) ||
    "";
  return {
    status: "ok",
    name: (place.displayName && place.displayName.text) || "",
    url: place.googleMapsUri || fallbackUrl,
    rating: typeof place.rating === "number" ? place.rating : null,
    count: typeof place.userRatingCount === "number" ? place.userRatingCount : 0,
    summary,
    photos,
    reviews,
  };
}

async function fetchGoogle({ hotel, key, fetchImpl, fallbackUrl }) {
  if (!key) return { status: "link", url: fallbackUrl };
  try {
    const headers = { "X-Goog-Api-Key": key, "Content-Type": "application/json" };
    const lookup = async (fields) => {
      if (hotel.googlePlaceId) {
        return getJson(
          fetchImpl,
          `${GOOGLE_BASE}/places/${encodeURIComponent(hotel.googlePlaceId)}?languageCode=he&regionCode=IL`,
          { headers: { ...headers, "X-Goog-FieldMask": fields.join(",") } }
        );
      }
      const body = { textQuery: buildSearchQuery(hotel), languageCode: "he", regionCode: "IL", pageSize: 1 };
      if (typeof hotel.lat === "number" && typeof hotel.lng === "number") {
        body.locationBias = { circle: { center: { latitude: hotel.lat, longitude: hotel.lng }, radius: 15000 } };
      }
      const data = await getJson(fetchImpl, `${GOOGLE_BASE}/places:searchText`, {
        method: "POST",
        headers: { ...headers, "X-Goog-FieldMask": fields.map((f) => `places.${f}`).join(",") },
        body: JSON.stringify(body),
      });
      return (data.places || [])[0];
    };
    let place;
    try {
      place = await lookup(GOOGLE_FIELDS);
    } catch (err) {
      if (err.status !== 400) throw err;
      console.warn("Google Places full request rejected, retrying basic fields:", err.message);
      place = await lookup(BASIC_GOOGLE_FIELDS);
    }
    if (!place) return { status: "not_found", url: fallbackUrl };
    return normalizeGooglePlace(place, fallbackUrl);
  } catch (err) {
    console.warn("Google Places error:", err && err.message);
    return { status: "error", url: fallbackUrl, detail: safeDetail(err) };
  }
}

async function fetchTripadvisor({ hotel, key, fetchImpl, fallbackUrl, referer }) {
  if (!key) return { status: "link", url: fallbackUrl };
  const k = encodeURIComponent(key);
  const opts = { headers: { accept: "application/json", Referer: referer } };
  try {
    let id = hotel.tripadvisorId ? String(hotel.tripadvisorId) : "";
    if (!id) {
      const params = new URLSearchParams({ searchQuery: buildSearchQuery(hotel), category: "hotels", language: "iw" });
      if (typeof hotel.lat === "number" && typeof hotel.lng === "number") params.set("latLong", `${hotel.lat},${hotel.lng}`);
      const s = await getJson(fetchImpl, `${TA_BASE}/location/search?key=${k}&${params}`, opts);
      id = s.data && s.data[0] && String(s.data[0].location_id || "");
    }
    if (!id) return { status: "not_found", url: fallbackUrl };
    const base = `${TA_BASE}/location/${encodeURIComponent(id)}`;
    const [details, revs] = await Promise.all([
      getJson(fetchImpl, `${base}/details?key=${k}&language=iw&currency=ILS`, opts),
      getJson(fetchImpl, `${base}/reviews?key=${k}&language=iw`, opts).catch(() => ({ data: [] })),
    ]);
    const rating = parseFloat(details.rating);
    const count = parseInt(details.num_reviews, 10);
    return {
      status: "ok",
      name: details.name || "",
      url: details.web_url || fallbackUrl,
      rating: Number.isFinite(rating) ? rating : null,
      count: Number.isFinite(count) ? count : 0,
      ranking: (details.ranking_data && details.ranking_data.ranking_string) || "",
      reviews: (revs.data || []).slice(0, MAX_REVIEWS).map((r) => ({
        author: (r.user && r.user.username) || "",
        rating: typeof r.rating === "number" ? r.rating : null,
        title: r.title || "",
        text: r.text || "",
        date: (r.published_date || "").slice(0, 10),
        url: r.url || "",
      })),
    };
  } catch (err) {
    console.warn("TripAdvisor error:", err && err.message);
    return { status: "error", url: fallbackUrl, detail: safeDetail(err) };
  }
}

function cleanKey(value) {
  return String(value || "").trim().replace(/^["']+|["']+$/g, "").trim();
}

function keyFingerprint(key) {
  return `key length ${key.length}, starts with AIza: ${key.startsWith("AIza") ? "yes" : "no"}`;
}

function createExternalReviewsHandler({ env = process.env, fetchImpl = globalThis.fetch, hotels } = {}) {
  const list = hotels || require("../data/hotels.json");
  const byId = new Map(list.map((h) => [String(h.id), h]));

  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const id = String((req.query && req.query.id) || "");
    if (!/^\d{1,5}$/.test(id)) return res.status(400).json({ error: "Invalid hotel id" });
    const hotel = byId.get(id);
    if (!hotel) return res.status(404).json({ error: "Hotel not found" });

    const links = searchLinks(hotel);
    const googleKey = cleanKey(env.GOOGLE_PLACES_API_KEY);
    const [google, tripadvisor] = await Promise.all([
      fetchGoogle({ hotel, key: googleKey, fetchImpl, fallbackUrl: links.google }).then((g) =>
        g.status === "error" ? { ...g, detail: `${g.detail} (${keyFingerprint(googleKey)})` } : g
      ),
      fetchTripadvisor({
        hotel,
        key: cleanKey(env.TRIPADVISOR_API_KEY),
        fetchImpl,
        fallbackUrl: links.tripadvisor,
        referer: env.SITE_URL || "https://shikum-hotels.vercel.app",
      }),
    ]);

    const allOk = google.status === "ok" && (tripadvisor.status === "ok" || !env.TRIPADVISOR_API_KEY);
    res.setHeader("Cache-Control", allOk ? CACHE_HEADER : SHORT_CACHE_HEADER);
    return res.status(200).json({
      hotelId: hotel.id,
      google,
      tripadvisor,
      booking: { status: "link", url: links.booking },
    });
  };
}

const defaultHandler = (req, res) => createExternalReviewsHandler()(req, res);
module.exports = defaultHandler;
module.exports.createExternalReviewsHandler = createExternalReviewsHandler;
module.exports.buildSearchQuery = buildSearchQuery;
