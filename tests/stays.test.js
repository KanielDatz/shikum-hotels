const test = require("node:test");
const assert = require("node:assert/strict");

const { createCheckinHandler, distanceMeters } = require("../api/checkin");
const { createAdminVerifyHandler } = require("../api/admin-verify-stay");
const { createGoogleRatingsHandler } = require("../api/google-ratings");

const HOTELS = [
  { id: 1, name: "מלון א – אילת", lat: 29.55, lng: 34.95 },
  { id: 2, name: "מלון ב – טבריה", lat: 32.79, lng: 35.53 },
];

function mockRes() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
  };
}

function fakeAdmin({ users = {}, tokens = { "tok-member": "u1", "tok-admin": "admin1", "tok-plain": "u2" } } = {}) {
  const docs = { ...Object.fromEntries(Object.entries(users).map(([k, v]) => [`users/${k}`, v])) };
  const writes = [];
  const admin = {
    auth: () => ({
      verifyIdToken: async (t) => {
        if (!tokens[t]) throw new Error("bad token");
        return { uid: tokens[t], name: "x" };
      },
    }),
    firestore: Object.assign(
      () => ({
        collection: (c) => ({
          doc: (id) => ({
            get: async () => ({ exists: Boolean(docs[`${c}/${id}`]), data: () => docs[`${c}/${id}`] }),
            set: async (data) => { docs[`${c}/${id}`] = data; writes.push({ op: "set", path: `${c}/${id}`, data }); },
            delete: async () => { delete docs[`${c}/${id}`]; writes.push({ op: "delete", path: `${c}/${id}` }); },
          }),
        }),
      }),
      { FieldValue: { serverTimestamp: () => "TS" } }
    ),
  };
  return { admin, docs, writes };
}

const USERS = { u1: { verified: true }, u2: { verified: false }, admin1: { verified: true, role: "admin" } };

function googleLocationFetch(lat, lng) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return { ok: true, status: 200, json: async () => ({ places: [{ location: { latitude: lat, longitude: lng } }] }) };
  };
  fn.calls = calls;
  return fn;
}

const req = (token, body) => ({ method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body });

test("distanceMeters is roughly right", () => {
  const d = distanceMeters(29.55, 34.95, 29.551, 34.95);
  assert.ok(d > 100 && d < 120, String(d));
});

test("checkin requires a signed-in verified member", async () => {
  const { admin } = fakeAdmin({ users: USERS });
  const h = createCheckinHandler({ getAdmin: () => admin, env: {}, fetchImpl: googleLocationFetch(0, 0), hotels: HOTELS });
  let res = mockRes();
  await h(req(null, { hotelId: 1, lat: 29.55, lng: 34.95 }), res);
  assert.equal(res.statusCode, 401);
  res = mockRes();
  await h(req("tok-plain", { hotelId: 1, lat: 29.55, lng: 34.95 }), res);
  assert.equal(res.statusCode, 403);
});

test("checkin validates input", async () => {
  const { admin } = fakeAdmin({ users: USERS });
  const h = createCheckinHandler({ getAdmin: () => admin, env: {}, fetchImpl: googleLocationFetch(0, 0), hotels: HOTELS });
  for (const body of [{ hotelId: 1, lat: "x", lng: 1 }, { hotelId: 1, lat: 99, lng: 1 }, { hotelId: 999, lat: 29, lng: 34 }]) {
    const res = mockRes();
    await h(req("tok-member", body), res);
    assert.ok([400, 404].includes(res.statusCode), JSON.stringify(body));
  }
});

test("checkin near the Google location writes a gps stay without coordinates", async () => {
  const { admin, docs } = fakeAdmin({ users: USERS });
  const fetchImpl = googleLocationFetch(29.5600, 34.9600);
  const h = createCheckinHandler({ getAdmin: () => admin, env: { GOOGLE_PLACES_API_KEY: "k" }, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h(req("tok-member", { hotelId: 1, lat: 29.5605, lng: 34.9603, accuracy: 30 }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.verified, true);
  const stay = docs["stays/u1_1"];
  assert.equal(stay.userId, "u1");
  assert.equal(stay.hotelId, 1);
  assert.equal(stay.method, "gps");
  assert.ok(!JSON.stringify(stay).includes("29.56"));
  assert.match(fetchImpl.calls[0].opts.headers["X-Goog-FieldMask"], /places\.location/);
});

test("checkin far from the hotel is rejected with the distance", async () => {
  const { admin, docs } = fakeAdmin({ users: USERS });
  const h = createCheckinHandler({ getAdmin: () => admin, env: { GOOGLE_PLACES_API_KEY: "k" }, fetchImpl: googleLocationFetch(29.56, 34.96), hotels: HOTELS });
  const res = mockRes();
  await h(req("tok-member", { hotelId: 1, lat: 31.77, lng: 35.21, accuracy: 20 }), res);
  assert.equal(res.statusCode, 422);
  assert.equal(res.body.verified, false);
  assert.ok(res.body.distanceMeters > 100000);
  assert.equal(docs["stays/u1_1"], undefined);
});

test("checkin falls back to hotels.json coords with a 2 km radius when Google is unavailable", async () => {
  const { admin, docs } = fakeAdmin({ users: USERS });
  const h = createCheckinHandler({ getAdmin: () => admin, env: {}, fetchImpl: googleLocationFetch(0, 0), hotels: HOTELS });
  let res = mockRes();
  await h(req("tok-member", { hotelId: 1, lat: 29.56, lng: 34.95, accuracy: 50 }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.ok(docs["stays/u1_1"]);
  res = mockRes();
  await h(req("tok-member", { hotelId: 2, lat: 32.9, lng: 35.53, accuracy: 50 }), res);
  assert.equal(res.statusCode, 422);
});

test("admin-verify-stay requires role admin", async () => {
  const { admin, docs } = fakeAdmin({ users: USERS });
  const h = createAdminVerifyHandler({ getAdmin: () => admin, hotels: HOTELS });
  const res = mockRes();
  await h(req("tok-member", { userId: "u2", hotelId: 1 }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(docs["stays/u2_1"], undefined);
});

test("admin-verify-stay grants and revokes", async () => {
  const { admin, docs } = fakeAdmin({ users: USERS });
  const h = createAdminVerifyHandler({ getAdmin: () => admin, hotels: HOTELS });
  let res = mockRes();
  await h(req("tok-admin", { userId: "u2", hotelId: 1 }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    { method: docs["stays/u2_1"].method, grantedBy: docs["stays/u2_1"].grantedBy, hotelId: docs["stays/u2_1"].hotelId },
    { method: "admin", grantedBy: "admin1", hotelId: 1 }
  );
  res = mockRes();
  await h(req("tok-admin", { userId: "u2", hotelId: 1, revoke: true }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(docs["stays/u2_1"], undefined);
});

test("admin-verify-stay rejects malformed user ids", async () => {
  const { admin } = fakeAdmin({ users: USERS });
  const h = createAdminVerifyHandler({ getAdmin: () => admin, hotels: HOTELS });
  const res = mockRes();
  await h(req("tok-admin", { userId: "../users/x", hotelId: 1 }), res);
  assert.equal(res.statusCode, 400);
});

test("google-ratings returns rating per hotel and caches for a month", async () => {
  let n = 0;
  const fetchImpl = async (url, opts) => {
    n++;
    assert.equal(opts.headers["X-Goog-FieldMask"], "places.rating,places.userRatingCount");
    const isTiberias = JSON.parse(opts.body).textQuery.includes("טבריה");
    return { ok: true, status: 200, json: async () => ({ places: isTiberias ? [] : [{ rating: 4.3, userRatingCount: 900 }] }) };
  };
  const h = createGoogleRatingsHandler({ env: { GOOGLE_PLACES_API_KEY: "k" }, fetchImpl, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET" }, res);
  assert.equal(n, 2);
  assert.deepEqual(res.body.ratings, { 1: { rating: 4.3, count: 900 } });
  assert.match(res.headers["Cache-Control"], /s-maxage=2592000/);
});

test("google-ratings without a key returns empty and short cache", async () => {
  const h = createGoogleRatingsHandler({ env: {}, fetchImpl: async () => { throw new Error("no"); }, hotels: HOTELS });
  const res = mockRes();
  await h({ method: "GET" }, res);
  assert.deepEqual(res.body.ratings, {});
  assert.match(res.headers["Cache-Control"], /s-maxage=600\b/);
});

test("google-ratings stops on daily quota (429) and caches partial results for a day only", async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: `מלון ${i + 1}`, city: "אילת", lat: 29.55, lng: 34.95 }));
  let n = 0;
  const fetchImpl = async () => {
    n++;
    if (n > 3) return { ok: false, status: 429, json: async () => ({ error: { message: "Quota exceeded" } }), text: async () => "Quota exceeded" };
    return { ok: true, status: 200, json: async () => ({ places: [{ rating: 4.1, userRatingCount: 10 }] }) };
  };
  const h = createGoogleRatingsHandler({ env: { GOOGLE_PLACES_API_KEY: "k" }, fetchImpl, hotels: many });
  const res = mockRes();
  await h({ method: "GET" }, res);
  assert.equal(Object.keys(res.body.ratings).length, 3);
  assert.ok(n < 30, `should stop early, made ${n} calls`);
  assert.match(res.headers["Cache-Control"], /s-maxage=86400\b/);
});
