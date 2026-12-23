const test = require("node:test");
const assert = require("node:assert/strict");

const publicConfigHandler = require("../api/public-config");
const verifyMemberModule = require("../api/verify-member");
const { createFakeAdmin } = require("./helpers/fake-admin");

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

test("public-config returns configured=false when Firebase env vars are absent", () => {
  const cfg = publicConfigHandler.readPublicConfig({});
  assert.equal(cfg.configured, false);
  assert.equal(cfg.firebase, null);
  assert.ok(cfg.gatekeeper.screeningQuestion.length > 0);
});

test("public-config reads VITE_FIREBASE_* without exposing secrets", () => {
  const cfg = publicConfigHandler.readPublicConfig({
    VITE_FIREBASE_API_KEY: "test-api-key",
    VITE_FIREBASE_AUTH_DOMAIN: "demo.firebaseapp.com",
    VITE_FIREBASE_PROJECT_ID: "demo-proj",
    COMMUNITY_INVITE_CODE: "SUPER_SECRET_SHOULD_NOT_LEAK",
    FIREBASE_SERVICE_ACCOUNT: '{"private_key":"SECRET"}',
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.firebase.projectId, "demo-proj");
  const serialized = JSON.stringify(cfg);
  assert.ok(!serialized.includes("SUPER_SECRET_SHOULD_NOT_LEAK"));
  assert.ok(!serialized.includes("private_key"));
});

async function verify(fake, body, token = "valid-id-token") {
  const handler = verifyMemberModule.createVerifyHandler({ env: { COMMUNITY_INVITE_CODE: "SHIKUM2026" }, getAdmin: () => fake.admin });
  const res = createMockRes();
  await handler({ method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body }, res);
  return res;
}

test("verify-member rejects missing bearer token with 401", async () => {
  assert.equal((await verify(createFakeAdmin(), {}, null)).statusCode, 401);
});

test("verify-member does not reveal whether a code is right without a valid sign-in", async () => {
  const right = await verify(createFakeAdmin(), { inviteCode: "SHIKUM2026", screeningAnswer: "אשת טורס" }, "forged");
  const wrong = await verify(createFakeAdmin(), { inviteCode: "WRONG", screeningAnswer: "אשת טורס" }, "forged");
  assert.equal(right.statusCode, 401);
  assert.deepEqual(right.body, wrong.body);
});

test("verify-member rejects wrong invite code with 403", async () => {
  const fake = createFakeAdmin();
  assert.equal((await verify(fake, { inviteCode: "WRONG", screeningAnswer: "אשת טורס" })).statusCode, 403);
  assert.equal(fake.docs["users/uid-123"], undefined);
});

test("verify-member rejects wrong screening answer with 403", async () => {
  assert.equal((await verify(createFakeAdmin(), { inviteCode: "SHIKUM2026", screeningAnswer: "תשובה שגויה" })).statusCode, 403);
});

test("verify-member blocks after 10 failed attempts and reopens after an hour", async () => {
  const fake = createFakeAdmin();
  const good = { inviteCode: "SHIKUM2026", screeningAnswer: "אשת טורס" };
  for (let i = 0; i < 10; i++) assert.equal((await verify(fake, { ...good, inviteCode: `guess${i}` })).statusCode, 403);
  assert.equal((await verify(fake, good)).statusCode, 429);
  fake.docs["verify_attempts/uid-123"].windowStart -= 61 * 60 * 1000;
  assert.equal((await verify(fake, good)).statusCode, 200);
});

test("verify-member sets verified=true for valid token, invite code, and screening answer", async () => {
  const fake = createFakeAdmin();
  const res = await verify(fake, { inviteCode: "shikum2026", screeningAnswer: "השטיח המעופף" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.verified, true);
  assert.equal(res.body.uid, "uid-123");
  const write = fake.writes.find((w) => w.path === "users/uid-123");
  assert.equal(write.data.verified, true);
  assert.equal(write.opts.merge, true);
});
