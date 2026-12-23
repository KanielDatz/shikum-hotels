const test = require("node:test");
const assert = require("node:assert/strict");

const { createGoogleRatingsHandler } = require("../api/google-ratings");

const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 24);
const HOTELS = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: `H${i + 1}` }));

/** In-memory Firestore: one document, deep merge on set, serialized transactions. */
function fakeStore(initial) {
  const state = { doc: initial, failReads: false, failWrites: false };
  const merge = (a, b) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) {
      // Like real Firestore: an empty map in a merge write replaces the stored map.
      const isMap = v && typeof v === "object" && Object.keys(v).length;
      out[k] = isMap ? merge(out[k] || {}, v) : v;
    }
    return out;
  };
  const ref = {
    async get() {
      if (state.failReads) throw new Error("firestore down");
      const data = state.doc && structuredClone(state.doc);
      return { exists: !!data, data: () => data };
    },
    async set(data, opts) {
      if (state.failWrites) throw new Error("firestore down");
      assert.deepEqual(opts, { merge: true });
      state.doc = merge(state.doc || {}, structuredClone(data));
    },
  };
  let queue = Promise.resolve();
  const db = {
    collection: () => ({ doc: () => ref }),
    runTransaction(fn) {
      const run = queue.then(async () => {
        const writes = [];
        const out = await fn({ get: (r) => r.get(), set: (r, d, o) => writes.push([r, d, o]) });
        for (const [r, d, o] of writes) await r.set(d, o);
        return out;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
  return { state, getAdmin: () => ({ firestore: () => db }) };
}

function google({ quota = Infinity, rating = 4.5, missing = [] } = {}) {
  const g = { calls: 0, quota, rating };
  g.fetchImpl = async (_url, opts) => {
    g.calls++;
    if (g.calls > g.quota) return { ok: false, status: 429, json: async () => ({}) };
    const name = JSON.parse(opts.body).textQuery;
    const places = missing.includes(name) ? [] : [{ rating: g.rating, userRatingCount: 10 }];
    return { ok: true, status: 200, json: async () => ({ places }) };
  };
  return g;
}

async function load({ store, g, now = T0, env = {} }) {
  const res = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await createGoogleRatingsHandler({
      env: { GOOGLE_PLACES_API_KEY: "k", VERCEL_ENV: "production", ...env },
      fetchImpl: g.fetchImpl,
      hotels: HOTELS,
      getAdmin: store.getAdmin,
      now: () => now,
    })({ method: "GET", query: {} }, res);
  } finally {
    console.warn = warn;
  }
  assert.equal(res.statusCode, 200);
  return { ratings: res.body.ratings, count: Object.keys(res.body.ratings).length, maxAge: Number(/s-maxage=(\d+)/.exec(res.headers["Cache-Control"])[1]) };
}

test("a new deployment reuses stored ratings instead of searching Google", async () => {
  const store = fakeStore();
  const g = google();
  await load({ store, g });
  assert.equal(g.calls, 20);
  const second = await load({ store, g, now: T0 + 5 * DAY });
  assert.equal(g.calls, 20);
  assert.deepEqual(second.ratings["1"], { rating: 4.5, count: 10 });
  assert.equal(second.count, 20);
});

test("stored ratings are refreshed after 30 days", async () => {
  const store = fakeStore();
  const g = google();
  await load({ store, g });
  g.rating = 3.9;
  const later = await load({ store, g, now: T0 + 30 * DAY });
  assert.equal(g.calls, 40);
  assert.equal(later.ratings["1"].rating, 3.9);
});

test("preview deployments show stored ratings and never search", async () => {
  const g = google();
  const store = fakeStore({ ratings: { 1: { rating: 4.1, count: 3, at: T0 - 40 * DAY } } });
  const r = await load({ store, g, env: { VERCEL_ENV: "preview" } });
  assert.equal(g.calls, 0);
  assert.deepEqual(r.ratings, { 1: { rating: 4.1, count: 3 } });
});

test("a preview without Firebase never searches", async () => {
  const g = google();
  const r = await load({ store: { getAdmin() { throw new Error("not configured"); } }, g, env: { VERCEL_ENV: "preview" } });
  assert.equal(g.calls, 0);
  assert.equal(r.count, 0);
});

test("after the quota runs out, only the missing hotels are searched, an hour later", async () => {
  const store = fakeStore();
  const g = google({ quota: 5 });
  const first = await load({ store, g });
  assert.equal(first.count, 5);
  assert.equal(first.maxAge, 3600);
  const spent = g.calls;
  g.quota = Infinity;

  const soon = await load({ store, g, now: T0 + 10 * 60000 });
  assert.equal(g.calls, spent);
  assert.equal(soon.count, 5);
  assert.equal(soon.maxAge, 50 * 60);

  const hour = await load({ store, g, now: T0 + 3600000 });
  assert.equal(g.calls, spent + 15);
  assert.equal(hour.count, 20);
});

test("an old rating stays visible when its refresh fails", async () => {
  const ratings = Object.fromEntries(HOTELS.map((h) => [h.id, { rating: 4.2, count: 7, at: T0 - 31 * DAY }]));
  const store = fakeStore({ ratings });
  const g = google({ quota: 0 });
  assert.equal((await load({ store, g })).count, 20);
  assert.equal((await load({ store, g, now: T0 + 60000 })).count, 20);
});

test("simultaneous visitors trigger one round of searches", async () => {
  const store = fakeStore();
  const g = google();
  const all = await Promise.all([load({ store, g }), load({ store, g }), load({ store, g })]);
  assert.equal(g.calls, 20);
  assert.deepEqual(all.map((r) => r.maxAge).sort((a, b) => a - b).slice(0, 2), [120, 120]);
});

test("a hotel Google does not know is not searched again on every load", async () => {
  const store = fakeStore();
  const g = google({ missing: ["H3"] });
  const first = await load({ store, g });
  assert.equal(first.ratings["3"], undefined);
  await load({ store, g, now: T0 + 2 * DAY });
  assert.equal(g.calls, 20);
});

test("when Firestore cannot be read, nothing is spent on Google", async () => {
  const store = fakeStore();
  store.state.failReads = true;
  const g = google();
  const r = await load({ store, g });
  assert.equal(g.calls, 0);
  assert.equal(r.maxAge, 600);
});

test("ratings are still shown when saving them fails", async () => {
  const store = fakeStore();
  const g = google();
  const real = g.fetchImpl;
  g.fetchImpl = (...a) => { store.state.failWrites = true; return real(...a); };
  const r = await load({ store, g });
  assert.equal(r.count, 20);
  assert.equal(r.maxAge, 86400);
});
