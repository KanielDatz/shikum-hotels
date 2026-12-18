const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createExternalReviewsHandler,
  buildSearchQuery,
} = require("../api/external-reviews");
const { createPlacePhotoHandler } = require("../api/place-photo");

const HOTELS = [
  { id: 1, name: "אגמים (ישרוטל) – אילת", primaryRegion: "אילת", lat: 29.55, lng: 34.96 },
  { id: 2, name: "מלון עם מזהה", primaryRegion: "ים המלח", lat: 31.2, lng: 35.36, googlePlaceId: "ChIJfixed", tripadvisorId: "777" },
];

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
    end() { return this; },
  };
}

function jsonResponse(payload, ok = true, status = 200) {
  return { ok, status, json: async () => payload };
}

const GOOGLE_PLACE = {
  id: "ChIJabc",
  displayName: { text: "Isrotel Agamim" },
  rating: 4.4,
  userRatingCount: 5321,
  googleMapsUri: "https://maps.google.com/?cid=1",
  reviewSummary: { text: { text: "Guests praise the pool." } },
  photos: [
    { name: "places/ChIJabc/photos/PH1", authorAttributions: [{ displayName: "Dana", uri: "https://maps.google.com/u/1" }] },
  ],
  reviews: [
    {
      rating: 5,
      text: { text: "Great breakfast" },
      relativePublishTimeDescription: "a month ago",
      authorAttribution: { displayName: "Avi", uri: "https://maps.google.com/u/2" },
    },
  ],
};

function makeFetch({ googleThrows = false } = {}) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = String(url);
    if (u.includes("places.googleapis.com")) {
      if (googleThrows) throw new Error("boom");
      if (u.includes("places:searchText")) return jsonResponse({ places: [GOOGLE_PLACE] });
      return jsonResponse(GOOGLE_PLACE);
    }
    if (u.includes("/location/search")) return jsonResponse({ data: [{ location_id: "555" }] });
    if (u.includes("/details")) {
      return jsonResponse({
        rating: "4.5",
        num_reviews: "1200",
        ranking_data: { ranking_string: "#3 of 50 hotels in Eilat" },
        web_url: "https://www.tripadvisor.com/Hotel_Review-555",
      });
    }
    if (u.includes("/reviews")) {
      return jsonResponse({
        data: [{ rating: 4, title: "Nice", text: "Good stay", published_date: "2026-10-01T00:00:00Z", url: "https://www.tripadvisor.com/r/1", user: { username: "rina" } }],
      });
    }
    return jsonResponse({}, false, 404);
  };
  fn.calls = calls;
  return fn;
}

const KEYS = { GOOGLE_PLACES_API_KEY: "G_SECRET_KEY", TRIPADVISOR_API_KEY: "TA_SECRET_KEY" };

test("buildSearchQuery strips punctuation from hotel name", () => {
  assert.equal(buildSearchQuery(HOTELS[0]), "אגמים ישרוטל אילת");
});

test("external-reviews rejects non-numeric id with 400 and no upstream call", async () => {
  const fetchImpl = makeFetch();
  const h = createExternalReviewsHandler({ env: KEYS, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "abc" } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(fetchImpl.calls.length, 0);
});

test("external-reviews returns 404 for unknown hotel", async () => {
  const h = createExternalReviewsHandler({ env: KEYS, fetchImpl: makeFetch(), hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "999" } }, res);
  assert.equal(res.statusCode, 404);
});

test("without keys every source falls back to a search link", async () => {
  const fetchImpl = makeFetch();
  const h = createExternalReviewsHandler({ env: {}, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "1" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.google.status, "link");
  assert.match(res.body.google.url, /google\.com\/maps/);
  assert.equal(res.body.tripadvisor.status, "link");
  assert.match(res.body.tripadvisor.url, /tripadvisor/);
  assert.equal(res.body.booking.status, "link");
  assert.match(res.body.booking.url, /booking\.com/);
  assert.equal(fetchImpl.calls.length, 0);
});

test("google and tripadvisor data are normalized and keys never leak", async () => {
  const fetchImpl = makeFetch();
  const h = createExternalReviewsHandler({ env: KEYS, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "1" } }, res);
  const g = res.body.google;
  assert.equal(g.status, "ok");
  assert.equal(g.rating, 4.4);
  assert.equal(g.count, 5321);
  assert.equal(g.summary, "Guests praise the pool.");
  assert.equal(g.url, "https://maps.google.com/?cid=1");
  assert.equal(g.reviews[0].author, "Avi");
  assert.equal(g.reviews[0].text, "Great breakfast");
  assert.equal(g.photos[0].src, "/api/place-photo?name=places%2FChIJabc%2Fphotos%2FPH1");
  assert.equal(g.photos[0].attribution, "Dana");
  const t = res.body.tripadvisor;
  assert.equal(t.status, "ok");
  assert.equal(t.rating, 4.5);
  assert.equal(t.count, 1200);
  assert.equal(t.ranking, "#3 of 50 hotels in Eilat");
  assert.equal(t.reviews[0].author, "rina");
  assert.equal(t.reviews[0].title, "Nice");
  const s = JSON.stringify(res.body);
  assert.ok(!s.includes("G_SECRET_KEY"));
  assert.ok(!s.includes("TA_SECRET_KEY"));
  assert.match(res.headers["Cache-Control"], /s-maxage=86400/);
});

test("googlePlaceId and tripadvisorId overrides skip searching", async () => {
  const fetchImpl = makeFetch();
  const h = createExternalReviewsHandler({ env: KEYS, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "2" } }, res);
  const urls = fetchImpl.calls.map((c) => c.url);
  assert.ok(urls.some((u) => u.includes("/v1/places/ChIJfixed")));
  assert.ok(!urls.some((u) => u.includes("searchText")));
  assert.ok(!urls.some((u) => u.includes("/location/search")));
  assert.ok(urls.some((u) => u.includes("/location/777/details")));
});

test("a failing source does not break the others", async () => {
  const h = createExternalReviewsHandler({ env: KEYS, fetchImpl: makeFetch({ googleThrows: true }), hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "1" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.google.status, "error");
  assert.match(res.body.google.url, /google\.com\/maps/);
  assert.equal(res.body.tripadvisor.status, "ok");
});

test("place-photo rejects names outside the Google photo pattern", async () => {
  const fetchImpl = makeFetch();
  const h = createPlacePhotoHandler({ env: KEYS, fetchImpl });
  for (const name of ["", "https://evil.com", "places/x/photos/y/../../z", "places/a b/photos/c"]) {
    const res = mockRes();
    await h({ method: "GET", query: { name } }, res);
    assert.equal(res.statusCode, 400, name);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test("place-photo returns 503 without a key", async () => {
  const h = createPlacePhotoHandler({ env: {}, fetchImpl: makeFetch() });
  const res = mockRes();
  await h({ method: "GET", query: { name: "places/A/photos/B" } }, res);
  assert.equal(res.statusCode, 503);
});

test("place-photo redirects to the Google photoUri", async () => {
  const fetchImpl = async (url) => {
    assert.match(String(url), /places\/A\/photos\/B\/media\?maxWidthPx=800&skipHttpRedirect=true/);
    return jsonResponse({ photoUri: "https://lh3.googleusercontent.com/p/xyz" });
  };
  const h = createPlacePhotoHandler({ env: KEYS, fetchImpl });
  const res = mockRes();
  await h({ method: "GET", query: { name: "places/A/photos/B" } }, res);
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.Location, "https://lh3.googleusercontent.com/p/xyz");
  assert.match(res.headers["Cache-Control"], /s-maxage=86400/);
});

test("fallback responses are cached briefly so config fixes show up fast", async () => {
  const h = createExternalReviewsHandler({ env: {}, fetchImpl: makeFetch(), hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "1" } }, res);
  assert.match(res.headers["Cache-Control"], /s-maxage=60\b/);
});

test("google retries without optional fields when the full field mask is rejected", async () => {
  const masks = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("places:searchText")) {
      const mask = opts.headers["X-Goog-FieldMask"];
      masks.push(mask);
      if (mask.includes("reviewSummary")) {
        return { ok: false, status: 400, json: async () => ({ error: { message: "Invalid field: reviewSummary" } }) };
      }
      return jsonResponse({ places: [{ ...GOOGLE_PLACE, reviewSummary: undefined, editorialSummary: { text: "Beach resort" } }] });
    }
    return jsonResponse({}, false, 404);
  };
  const h = createExternalReviewsHandler({ env: { GOOGLE_PLACES_API_KEY: "k" }, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "1" } }, res);
  assert.equal(masks.length, 2);
  assert.ok(!masks[1].includes("reviewSummary"));
  assert.equal(res.body.google.status, "ok");
  assert.equal(res.body.google.summary, "Beach resort");
});

test("error responses include Google's reason without the key", async () => {
  const fetchImpl = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "API key not valid. Key AIzaSyFAKEFAKEFAKEFAKEFAKEFAKE123 rejected" } }) });
  const h = createExternalReviewsHandler({ env: { GOOGLE_PLACES_API_KEY: "k" }, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "1" } }, res);
  assert.equal(res.body.google.status, "error");
  assert.match(res.body.google.detail, /API key not valid/);
  assert.ok(!res.body.google.detail.includes("AIzaSyFAKE"));
});

test("key is trimmed of quotes/whitespace and error shows a safe key fingerprint", async () => {
  let sentKey = "";
  const fetchImpl = async (url, opts) => {
    sentKey = opts.headers["X-Goog-Api-Key"];
    return { ok: false, status: 400, json: async () => ({ error: { message: "API key not valid." } }) };
  };
  const h = createExternalReviewsHandler({ env: { GOOGLE_PLACES_API_KEY: ' "AIzaABCDEFGHIJ"\n' }, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET", query: { id: "1" } }, res);
  assert.equal(sentKey, "AIzaABCDEFGHIJ");
  assert.match(res.body.google.detail, /key length 14, starts with AIza: yes/);
  assert.ok(!JSON.stringify(res.body).includes("ABCDEFGHIJ"));
});
