const test = require("node:test");
const assert = require("node:assert/strict");

const { createAdminVerifyMemberHandler } = require("../api/admin-verify-member");

function mockRes() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
  };
}

function fakeAdmin() {
  const docs = {
    "users/admin1": { verified: true, role: "admin" },
    "users/u2": { email: "u2@example.com" },
    "reviews/u2_1": { userId: "u2", hotelId: 1, authorVerified: false },
    "reviews/u2_2": { userId: "u2", hotelId: 2, authorVerified: false },
    "reviews/u9_1": { userId: "u9", hotelId: 1, authorVerified: false },
  };
  const tokens = { "tok-admin": "admin1", "tok-plain": "u2" };
  const admin = {
    auth: () => ({
      verifyIdToken: async (t) => {
        if (!tokens[t]) throw new Error("bad token");
        return { uid: tokens[t] };
      },
    }),
    firestore: Object.assign(
      () => ({
        collection: (c) => ({
          doc: (id) => ({
            get: async () => ({ exists: Boolean(docs[`${c}/${id}`]), data: () => docs[`${c}/${id}`] }),
            set: async (data, opts) => {
              docs[`${c}/${id}`] = opts && opts.merge ? { ...(docs[`${c}/${id}`] || {}), ...data } : data;
            },
          }),
          where: (field, _op, value) => ({
            get: async () => {
              const rows = Object.entries(docs)
                .filter(([path, d]) => path.startsWith(`${c}/`) && d[field] === value)
                .map(([path, d]) => ({ ref: path, data: () => d }));
              return { forEach: (fn) => rows.forEach(fn) };
            },
          }),
        }),
        batch: () => {
          const ops = [];
          return {
            update: (path, data) => ops.push([path, data]),
            commit: async () => ops.forEach(([path, data]) => { docs[path] = { ...docs[path], ...data }; }),
          };
        },
      }),
      { FieldValue: { serverTimestamp: () => "TS" } }
    ),
  };
  return { admin, docs };
}

const req = (token, body) => ({ method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body });

test("admin-verify-member requires role admin", async () => {
  const { admin, docs } = fakeAdmin();
  const h = createAdminVerifyMemberHandler({ getAdmin: () => admin, env: {} });
  const res = mockRes();
  await h(req("tok-plain", { userId: "u2" }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(docs["users/u2"].verified, undefined);
});

test("admin-verify-member verifies user and flips only their reviews", async () => {
  const { admin, docs } = fakeAdmin();
  const h = createAdminVerifyMemberHandler({ getAdmin: () => admin, env: {} });
  const res = mockRes();
  await h(req("tok-admin", { userId: "u2" }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { verified: true, reviewsUpdated: 2 });
  assert.equal(docs["users/u2"].verified, true);
  assert.equal(docs["users/u2"].email, "u2@example.com"); // merge keeps profile
  assert.equal(docs["reviews/u2_1"].authorVerified, true);
  assert.equal(docs["reviews/u2_2"].authorVerified, true);
  assert.equal(docs["reviews/u9_1"].authorVerified, false);
});

test("admin-verify-member rejects malformed user ids", async () => {
  const { admin } = fakeAdmin();
  const h = createAdminVerifyMemberHandler({ getAdmin: () => admin, env: {} });
  const res = mockRes();
  await h(req("tok-admin", { userId: "../etc" }), res);
  assert.equal(res.statusCode, 400);
});
