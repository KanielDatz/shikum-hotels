const test = require("node:test");
const assert = require("node:assert/strict");

const { createReviewPhotoHandler } = require("../api/review-photo");
const { readPublicConfig } = require("../api/public-config");
const { createFakeAdmin } = require("./helpers/fake-admin");

const HOST = "https://abc123.public.blob.vercel-storage.com";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]);
const T0 = Date.UTC(2026, 11, 24);
const HOTELS = [{ id: 1 }];

function setup() {
  const fake = createFakeAdmin(
    { "users/member": { verified: true }, "users/guest": {}, "users/boss": { verified: true, role: "admin" } },
    { member: "member", guest: "guest", boss: "boss" }
  );
  const blob = {
    puts: [],
    deleted: [],
    async put(path, body, opts) {
      if (blob.fail) throw new Error("store suspended");
      blob.puts.push({ path, size: body.length, opts });
      return { url: `${HOST}/${path}` };
    },
    async del(urls) { blob.deleted.push(...urls); },
  };
  return { fake, blob };
}

async function call({ fake, blob }, { method = "POST", token = "member", body = JPEG, query = { hotelId: "1" }, now = T0 } = {}) {
  const res = {
    setHeader() {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await createReviewPhotoHandler({ env: {}, getAdmin: () => fake.admin, getBlob: () => blob, hotels: HOTELS, now: () => now })(
      { method, query, headers: token ? { authorization: `Bearer ${token}` } : {}, body },
      res
    );
  } finally {
    console.warn = warn;
  }
  return res;
}

test("a verified member's photo is stored as a public JPEG in their own folder", async () => {
  const s = setup();
  const res = await call(s);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.url, new RegExp(`^${HOST}/review-photos/member/1-[0-9a-f-]{36}\\.jpg$`));
  assert.equal(s.blob.puts[0].opts.contentType, "image/jpeg");
  assert.equal(s.blob.puts[0].opts.access, "public");
});

test("only verified members can upload", async () => {
  const s = setup();
  assert.equal((await call(s, { token: null })).statusCode, 401);
  assert.equal((await call(s, { token: "guest" })).statusCode, 403);
  assert.equal(s.blob.puts.length, 0);
});

test("non-JPEG, oversized, empty files and unknown hotels are rejected", async () => {
  const s = setup();
  for (const body of [Buffer.from("<svg onload=alert(1)>"), Buffer.alloc(0), null, { a: 1 }]) {
    assert.equal((await call(s, { body })).statusCode, 400);
  }
  assert.equal((await call(s, { body: Buffer.concat([JPEG, Buffer.alloc(3 * 1024 * 1024)]) })).statusCode, 413);
  assert.equal((await call(s, { query: { hotelId: "99" } })).statusCode, 400);
  assert.equal(s.blob.puts.length, 0);
});

test("a member can upload 20 photos a day", async () => {
  const s = setup();
  for (let i = 0; i < 20; i++) assert.equal((await call(s)).statusCode, 200);
  assert.equal((await call(s)).statusCode, 429);
  assert.equal((await call(s, { now: T0 + 25 * 3600 * 1000 })).statusCode, 200);
});

test("a storage failure is reported without internal details", async () => {
  const s = setup();
  s.blob.fail = true;
  const res = await call(s);
  assert.equal(res.statusCode, 502);
  assert.ok(!JSON.stringify(res.body).includes("suspended"));
});

test("members delete only their own photos, admins any review photo", async () => {
  const s = setup();
  const mine = `${HOST}/review-photos/member/1-a.jpg`;
  const other = `${HOST}/review-photos/someone/1-b.jpg`;
  const del = (token, urls) => call(s, { method: "DELETE", token, body: { urls } });
  assert.equal((await del("member", [mine])).statusCode, 200);
  assert.equal((await del("member", [mine, other])).statusCode, 403);
  assert.equal((await del("member", [`${HOST}/review-photos/member/../someone/1-b.jpg`])).statusCode, 403);
  assert.deepEqual(s.blob.deleted, [mine]);
  assert.equal((await del("boss", [other])).statusCode, 200);
  for (const url of [`${HOST}/other/x.jpg`, "https://evil.example/review-photos/boss/x.jpg", "nonsense"]) {
    assert.equal((await del("boss", [url])).statusCode, 403, url);
  }
  assert.equal((await del("boss", "x")).statusCode, 400);
});

test("the page offers photo upload only when both Blob and Firebase Admin are set up", () => {
  const on = (env) => readPublicConfig(env).photoUploads;
  assert.equal(on({}), false);
  assert.equal(on({ BLOB_READ_WRITE_TOKEN: "t" }), false);
  assert.equal(on({ BLOB_READ_WRITE_TOKEN: "t", FIREBASE_SERVICE_ACCOUNT: "{}" }), true);
  assert.equal(on({ BLOB_STORE_ID: "store_x", FIREBASE_SERVICE_ACCOUNT: "{}" }), true);
});
