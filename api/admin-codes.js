/**
 * Vercel Serverless Function: POST /api/admin-codes (admins only)
 * Body: { action: "list" }
 *       { action: "add", label, code }
 *       { action: "setActive", id, active }
 *       { action: "remove", id }            only while nobody has joined with it
 *
 * Manages the community invite codes and shows how many members joined with each.
 */

const { getFirebaseAdmin, parseBody, authenticate, serverTimestamp } = require("./_lib/firebase");
const { DEFAULT_ID, normalizeCode, codeId, envCode } = require("./_lib/codes");

const ID_RE = /^[a-f0-9]{32}$/;
const MIN_CODE = 5;
const MAX_TEXT = 40;

async function listCodes(db, env) {
  const codes = [];
  let defaultJoins = 0;
  (await db.collection("community_codes").get()).forEach((d) => {
    const c = d.data();
    if (d.id === DEFAULT_ID) defaultJoins = c.joins || 0;
    else codes.push({ id: d.id, label: c.label, code: c.code, active: c.active === true, joins: c.joins || 0 });
  });
  if (envCode(env) || defaultJoins) {
    codes.push({ id: DEFAULT_ID, label: "הקוד הכללי (מוגדר ב-Vercel)", code: "", active: !!envCode(env), joins: defaultJoins });
  }
  return codes.sort((a, b) => b.joins - a.joins || a.label.localeCompare(b.label, "he"));
}

function createAdminCodesHandler({ getAdmin = getFirebaseAdmin, env = process.env } = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const ctx = await authenticate(req, res, getAdmin, env);
    if (!ctx) return;
    if (ctx.user.role !== "admin") return res.status(403).json({ error: "פעולה זו מותרת למנהלים בלבד." });

    const { db } = ctx;
    const body = parseBody(req) || {};
    const fail = (status, error) => res.status(status).json({ error });
    const done = async () => res.status(200).json({ codes: await listCodes(db, env) });

    if (body.action === "list") return done();

    if (body.action === "add") {
      const label = String(body.label || "").trim();
      const code = String(body.code || "").trim().replace(/\s+/g, " ");
      if (!label || label.length > MAX_TEXT) return fail(400, `נא למלא שם קהילה, עד ${MAX_TEXT} תווים.`);
      if (code.length < MIN_CODE || code.length > MAX_TEXT) return fail(400, `הקוד צריך להיות באורך ${MIN_CODE} עד ${MAX_TEXT} תווים.`);
      if (normalizeCode(code) === envCode(env)) return fail(409, "הקוד הזה כבר מוגדר כקוד הכללי.");
      const ref = db.collection("community_codes").doc(codeId(code));
      const added = await db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) return false;
        tx.set(ref, { label, code, active: true, joins: 0, createdAt: serverTimestamp(ctx.admin) });
        return true;
      });
      return added ? done() : fail(409, "הקוד הזה כבר קיים.");
    }

    if (body.action !== "setActive" && body.action !== "remove") return fail(400, "בקשה לא תקינה.");
    if (!ID_RE.test(String(body.id || ""))) return fail(404, "הקוד לא נמצא.");
    const ref = db.collection("community_codes").doc(body.id);
    const status = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return 404;
      if (body.action === "setActive") tx.set(ref, { active: body.active === true }, { merge: true });
      else if (snap.data().joins) return 409;
      else tx.delete(ref);
      return 200;
    });
    if (status === 404) return fail(404, "הקוד לא נמצא.");
    if (status === 409) return fail(409, "חברים כבר הצטרפו עם הקוד הזה. אפשר להשהות אותו.");
    return done();
  };
}

const defaultHandler = (req, res) => createAdminCodesHandler()(req, res);
module.exports = defaultHandler;
module.exports.createAdminCodesHandler = createAdminCodesHandler;
