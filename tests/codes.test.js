const test = require("node:test");
const assert = require("node:assert/strict");

const { createVerifyHandler } = require("../api/verify-member");
const { createAdminCodesHandler } = require("../api/admin-codes");
const { createFakeAdmin } = require("./helpers/fake-admin");

const TOKENS = { boss: "admin1", a: "ua", b: "ub", c: "uc" };
const setup = () => createFakeAdmin({ "users/admin1": { role: "admin", verified: true } }, TOKENS);

async function post(handler, token, body) {
  const res = {
    setHeader() {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  await handler({ method: "POST", headers: { authorization: `Bearer ${token}` }, body }, res);
  return res;
}
const codes = (fake, body, { token = "boss", env = {} } = {}) => post(createAdminCodesHandler({ env, getAdmin: () => fake.admin }), token, body);
const join = (fake, token, inviteCode, env = {}) =>
  post(createVerifyHandler({ env, getAdmin: () => fake.admin }), token, { inviteCode, screeningAnswer: "אשת טורס" });
const list = async (fake, env) => (await codes(fake, { action: "list" }, { env })).body.codes;

test("only admins can see or change community codes", async () => {
  const fake = setup();
  for (const body of [{ action: "list" }, { action: "add", label: "x", code: "abcde" }]) {
    assert.equal((await codes(fake, body, { token: "a" })).statusCode, 403);
  }
  assert.deepEqual(Object.keys(fake.docs), ["users/admin1"]);
});

test("members join with a dashboard code and are counted per community", async () => {
  const fake = setup();
  await codes(fake, { action: "add", label: "וואטסאפ דרום", code: "Darom2026" });
  await codes(fake, { action: "add", label: "טלגרם", code: "קבוצת טלגרם" });
  assert.equal((await join(fake, "a", " darom2026 ")).statusCode, 200);
  assert.equal((await join(fake, "b", "DAROM2026")).statusCode, 200);
  assert.equal((await join(fake, "c", "קבוצת  טלגרם")).statusCode, 200);
  assert.equal(fake.docs["users/ua"].verified, true);
  assert.deepEqual((await list(fake)).map((c) => [c.label, c.code, c.joins]), [
    ["וואטסאפ דרום", "Darom2026", 2],
    ["טלגרם", "קבוצת טלגרם", 1],
  ]);
});

test("which community a member came from is never stored", async () => {
  const fake = setup();
  await codes(fake, { action: "add", label: "דרום", code: "darom" });
  await join(fake, "a", "darom");
  const { id } = (await list(fake))[0];
  for (const [path, data] of Object.entries(fake.docs)) {
    if (path.startsWith("community_codes/")) assert.ok(!JSON.stringify(data).includes("ua"));
    else assert.ok(!JSON.stringify(data).includes(id) && !/darom|דרום/.test(JSON.stringify(data)), path);
  }
});

test("a member who verifies twice is counted once", async () => {
  const fake = setup();
  await codes(fake, { action: "add", label: "דרום", code: "darom" });
  await Promise.all([join(fake, "a", "darom"), join(fake, "a", "darom")]);
  assert.equal((await list(fake))[0].joins, 1);
});

test("a paused code stops working and can be resumed", async () => {
  const fake = setup();
  await codes(fake, { action: "add", label: "דרום", code: "darom" });
  await codes(fake, { action: "add", label: "צפון", code: "tsafon" });
  const { id } = (await list(fake)).find((c) => c.code === "darom");
  assert.equal((await codes(fake, { action: "setActive", id, active: false })).statusCode, 200);
  assert.equal((await join(fake, "a", "darom")).statusCode, 403);
  await codes(fake, { action: "setActive", id, active: true });
  assert.equal((await join(fake, "a", "darom")).statusCode, 200);
});

test("an unused code can be deleted, a used one only paused", async () => {
  const fake = setup();
  await codes(fake, { action: "add", label: "דרום", code: "darom" });
  await codes(fake, { action: "add", label: "צפון", code: "tsafon" });
  await join(fake, "a", "darom");
  const byCode = Object.fromEntries((await list(fake)).map((c) => [c.code, c.id]));
  assert.equal((await codes(fake, { action: "remove", id: byCode.darom })).statusCode, 409);
  assert.equal((await codes(fake, { action: "remove", id: byCode.tsafon })).statusCode, 200);
  assert.deepEqual((await list(fake)).map((c) => c.code), ["darom"]);
});

test("the Vercel code keeps working, is counted, and its text is not shown", async () => {
  const fake = setup();
  const env = { COMMUNITY_INVITE_CODE: "SHIKUM2026" };
  assert.equal((await join(fake, "a", "shikum2026", env)).statusCode, 200);
  assert.deepEqual(await list(fake, env), [{ id: "default", label: "הקוד הכללי (מוגדר ב-Vercel)", code: "", active: true, joins: 1 }]);
  assert.equal((await codes(fake, { action: "add", label: "כפול", code: "Shikum2026" }, { env })).statusCode, 409);
  assert.equal((await codes(fake, { action: "setActive", id: "default", active: false }, { env })).statusCode, 404);
});

test("bad input and duplicates are rejected", async () => {
  const fake = setup();
  await codes(fake, { action: "add", label: "דרום", code: "darom" });
  assert.equal((await codes(fake, { action: "add", label: "אחר", code: " DAROM " })).statusCode, 409);
  for (const body of [
    { action: "add", label: "", code: "abcde" },
    { action: "add", label: "x", code: "abcd" },
    { action: "add", label: "x".repeat(41), code: "abcde" },
    { action: "add", label: "x", code: "a".repeat(41) },
    { action: "nope" },
  ]) assert.equal((await codes(fake, body)).statusCode, 400, JSON.stringify(body));
  assert.equal((await codes(fake, { action: "remove", id: "../users" })).statusCode, 404);
  assert.equal((await list(fake)).length, 1);
});

test("with no code configured at all, members are told so and no attempt is counted", async () => {
  const fake = setup();
  assert.equal((await join(fake, "a", "anything")).statusCode, 503);
  assert.equal(fake.docs["verify_attempts/ua"], undefined);
});
