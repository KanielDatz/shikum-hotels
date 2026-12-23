/** In-memory Firebase Admin: tokens is { token: uid }, docs is { "collection/id": data }. */
function createFakeAdmin(docs = {}, tokens = { "valid-id-token": "uid-123" }) {
  const writes = [];
  const apply = (path, data, opts) => {
    const base = opts && opts.merge ? { ...docs[path] } : {};
    for (const [k, v] of Object.entries(data)) base[k] = v && v.__inc ? (Number(base[k]) || 0) + v.__inc : v;
    docs[path] = base;
    writes.push({ path, data, opts });
  };
  const ref = (path) => ({
    path,
    id: path.split("/")[1],
    get: async () => ({ id: path.split("/")[1], exists: path in docs, data: () => docs[path] }),
    set: async (data, opts) => apply(path, data, opts),
    delete: async () => { delete docs[path]; },
  });
  let queue = Promise.resolve();
  const db = {
    collection: (col) => ({
      doc: (id) => ref(`${col}/${id}`),
      get: async () => Promise.all(Object.keys(docs).filter((p) => p.startsWith(`${col}/`)).map((p) => ref(p).get())),
    }),
    runTransaction(fn) {
      const run = queue.then(async () => {
        const pending = [];
        const out = await fn({
          get: (r) => r.get(),
          set: (r, d, o) => pending.push(() => r.set(d, o)),
          delete: (r) => pending.push(() => r.delete()),
        });
        for (const w of pending) await w();
        return out;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
  const admin = {
    auth: () => ({
      verifyIdToken: async (token) => {
        if (!tokens[token]) throw new Error("bad token");
        return { uid: tokens[token], name: "Test User" };
      },
    }),
    firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => "SERVER_TS", increment: (n) => ({ __inc: n }) } }),
  };
  return { admin, docs, writes };
}

module.exports = { createFakeAdmin };
