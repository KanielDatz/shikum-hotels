const test = require("node:test");
const assert = require("node:assert/strict");

const { createExternalReviewsHandler } = require("../api/external-reviews");
const { createGoogleRatingsHandler } = require("../api/google-ratings");
const { createPlacePhotoHandler } = require("../api/place-photo");
const { createVerifiedStaysHandler } = require("../api/verified-stays");

const HOTELS = [{ id: 1, name: "מלון א" }];
const env = { GOOGLE_PLACES_API_KEY: "AIzaSyFAKE" };

async function call(handler, query = {}) {
  const res = {
    statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
    end() { return this; },
  };
  await handler({ method: "GET", query, headers: {} }, res);
  return res;
}

function stubFetch(status, body) {
  const fn = async (url) => {
    fn.urls.push(String(url));
    return { ok: status < 400, status, json: async () => body };
  };
  fn.urls = [];
  return fn;
}

test("cache-busting query parameters never reach Google", async () => {
  const f = stubFetch(200, { places: [] });
  const opts = { env, fetchImpl: f, hotels: HOTELS };
  assert.equal((await call(createExternalReviewsHandler(opts), { id: "1", x: "1" })).statusCode, 400);
  assert.equal((await call(createGoogleRatingsHandler(opts), { x: "1" })).statusCode, 400);
  assert.equal((await call(createPlacePhotoHandler(opts), { name: "places/a/photos/b", w: "801" })).statusCode, 400);
  assert.equal((await call(createPlacePhotoHandler(opts), { name: "places/a/photos/b", retry: "2" })).statusCode, 400);
  assert.equal(f.urls.length, 0);
});

test("upstream errors expose only a coarse reason", async () => {
  const cases = [
    [429, "Quota exceeded for consumer 'project_number:123'", "quota"],
    [400, "API key not valid. Please pass a valid API key.", "key_rejected"],
    [500, "boom", "unavailable"],
  ];
  for (const [status, message, reason] of cases) {
    const res = await call(createExternalReviewsHandler({ env, hotels: HOTELS, fetchImpl: stubFetch(status, { error: { message } }) }), { id: "1" });
    assert.deepEqual(Object.keys(res.body.google).sort(), ["reason", "status", "url"]);
    assert.equal(res.body.google.reason, reason);
  }
});

test("place-photo: normal month cache, retry one day, expired name remembered briefly", async () => {
  const ok = createPlacePhotoHandler({ env, fetchImpl: stubFetch(200, { photoUri: "https://lh3.googleusercontent.com/x" }) });
  const q = { name: "places/a/photos/b" };
  assert.match((await call(ok, q)).headers["Cache-Control"], /s-maxage=2592000/);
  assert.match((await call(ok, { ...q, retry: "1" })).headers["Cache-Control"], /s-maxage=86400/);
  const gone = await call(createPlacePhotoHandler({ env, fetchImpl: stubFetch(400, {}) }), q);
  assert.equal(gone.statusCode, 404);
  assert.match(gone.headers["Cache-Control"], /s-maxage=3600/);
  const busy = await call(createPlacePhotoHandler({ env, fetchImpl: stubFetch(429, {}) }), q);
  assert.equal(busy.statusCode, 502);
  assert.equal(busy.headers["Cache-Control"], undefined);
});

test("verified-stays lists only stays with a published review, without details", async () => {
  const stays = { u1_1: { userId: "u1", method: "gps", verifiedAt: "T" }, u2_1: { method: "admin", grantedBy: "a" }, u3_1: { method: "gps" } };
  const reviews = new Set(["u1_1", "u2_1"]);
  const db = {
    collection: () => ({
      get: async () => Object.entries(stays).map(([id, d]) => ({ id, data: () => d })),
      doc: (id) => id,
    }),
    getAll: async (...ids) => ids.map((id) => ({ id, exists: reviews.has(id) })),
  };
  const res = await call(createVerifiedStaysHandler({ getAdmin: () => ({ firestore: () => db }) }));
  assert.deepEqual(res.body, { stays: { u1_1: "gps", u2_1: "admin" } });

  const down = await call(createVerifiedStaysHandler({ getAdmin: () => { throw new Error("not configured"); } }));
  assert.equal(down.statusCode, 503);
  assert.equal(down.headers["Cache-Control"], undefined);
});
