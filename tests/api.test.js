const test = require("node:test");
const assert = require("node:assert/strict");

const publicConfigHandler = require("../api/public-config");
const verifyMemberModule = require("../api/verify-member");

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

test("verify-member rejects missing bearer token with 401", async () => {
  const handler = verifyMemberModule.createVerifyHandler({
    env: { COMMUNITY_INVITE_CODE: "SHIKUM2026" },
  });
  const res = createMockRes();
  await handler({ method: "POST", headers: {}, body: {} }, res);
  assert.equal(res.statusCode, 401);
});

test("verify-member rejects wrong invite code with 403", async () => {
  const handler = verifyMemberModule.createVerifyHandler({
    env: { COMMUNITY_INVITE_CODE: "SHIKUM2026" },
  });
  const res = createMockRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer fake-token" },
      body: { inviteCode: "WRONG", screeningAnswer: "אשת טורס" },
    },
    res
  );
  assert.equal(res.statusCode, 403);
});

test("verify-member rejects wrong screening answer with 403", async () => {
  const handler = verifyMemberModule.createVerifyHandler({
    env: { COMMUNITY_INVITE_CODE: "SHIKUM2026" },
  });
  const res = createMockRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer fake-token" },
      body: { inviteCode: "SHIKUM2026", screeningAnswer: "תשובה שגויה" },
    },
    res
  );
  assert.equal(res.statusCode, 403);
});

test("verify-member sets verified=true in Firestore for valid token, invite code, and screening answer", async () => {
  let writtenDoc = null;
  const fakeAdmin = {
    auth: () => ({
      verifyIdToken: async (token) => {
        assert.equal(token, "valid-id-token");
        return { uid: "uid-123", name: "Test User" };
      },
    }),
    firestore: Object.assign(
      () => ({
        collection: (col) => {
          assert.equal(col, "users");
          return {
            doc: (uid) => {
              assert.equal(uid, "uid-123");
              return {
                set: async (data, opts) => {
                  writtenDoc = { data, opts };
                },
              };
            },
          };
        },
      }),
      { FieldValue: { serverTimestamp: () => "SERVER_TS" } }
    ),
  };

  const handler = verifyMemberModule.createVerifyHandler({
    env: { COMMUNITY_INVITE_CODE: "SHIKUM2026" },
    getAdmin: () => fakeAdmin,
  });
  const res = createMockRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer valid-id-token" },
      body: { inviteCode: "shikum2026", screeningAnswer: "השטיח המעופף" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.verified, true);
  assert.equal(res.body.uid, "uid-123");
  assert.equal(writtenDoc.data.verified, true);
  assert.equal(writtenDoc.opts.merge, true);
});
