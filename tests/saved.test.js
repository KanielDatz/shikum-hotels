const test = require("node:test");
const assert = require("node:assert/strict");

async function setup({ user = { uid: "u1" }, docs = {}, fail = false } = {}) {
  const { createSavedStore } = await import("../assets/saved.mjs");
  let emit;
  const snap = () => ({ forEach: (fn) => Object.entries(docs).forEach(([id, d]) => fn({ id, data: () => d })) });
  const write = (fn) => (fail ? Promise.reject(new Error("denied")) : Promise.resolve(fn()));
  const sdk = {
    collection: (_db, name) => name,
    where: (...a) => a,
    query: (name, w) => ({ name, w }),
    doc: (_db, name, id) => ({ name, id }),
    serverTimestamp: () => "now",
    onSnapshot: (q, next, error) => {
      sdk.query_ = q;
      emit = { next: () => next(snap()), error };
      return () => { emit = null; };
    },
    setDoc: (ref, d, o) => write(() => { docs[ref.id] = { ...(o?.merge ? docs[ref.id] : {}), ...d }; }),
    deleteDoc: (ref) => write(() => { delete docs[ref.id]; }),
  };
  const cloud = { enabled: true, user, db: {}, sdk };
  const store = createSavedStore({ cloud, onChange: () => {} });
  store.watch();
  return { store, docs, cloud, sdk, load: () => emit.next(), error: () => emit.error(new Error("denied")) };
}

test("saves a favorite and a private note, only under the user's own id", async () => {
  const t = await setup();
  t.load();
  assert.deepEqual(t.sdk.query_, { name: "saved", w: ["userId", "==", "u1"] });
  await t.store.set(7, { favorite: true });
  await t.store.set(7, { note: "  חדר בקומה נמוכה " });
  assert.deepEqual(t.docs.u1_7, { userId: "u1", hotelId: 7, favorite: true, note: "חדר בקומה נמוכה", updatedAt: "now" });
  assert.equal(t.store.get(7).favorite, true);
  assert.equal(t.store.has(8), false);
});

test("removing the last mark deletes the record, a remaining note keeps it", async () => {
  const t = await setup({ docs: { u1_7: { userId: "u1", hotelId: 7, favorite: true, note: "x" } } });
  t.load();
  await t.store.set(7, { favorite: false });
  assert.equal(t.docs.u1_7.favorite, false);
  await t.store.set(7, { note: "" });
  assert.equal("u1_7" in t.docs, false);
  assert.equal(t.store.has(7), false);
});

test("a failed save is undone and reported", async () => {
  const t = await setup({ fail: true });
  t.load();
  await assert.rejects(t.store.set(7, { wish: true }));
  assert.equal(t.store.has(7), false);
});

test("nothing is written before the list has loaded, or after it failed to load", async () => {
  const t = await setup();
  await assert.rejects(t.store.set(7, { wish: true }), /טוענים/);
  t.error();
  await assert.rejects(t.store.set(7, { wish: true }), /לא זמינה/);
  assert.deepEqual(t.docs, {});
});

test("signing out clears the list", async () => {
  const t = await setup({ docs: { u1_7: { userId: "u1", hotelId: 7, wish: true } } });
  t.load();
  assert.equal(t.store.has(7), true);
  t.cloud.user = null;
  t.store.watch();
  assert.equal(t.store.has(7), false);
});
