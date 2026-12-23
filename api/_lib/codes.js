/**
 * Community invite codes, one document per community in the server-only
 * collection community_codes: { code, label, active, joins, createdAt }.
 *
 * Only a counter is kept. Which code a member used is never stored: a
 * community's name can hint at a medical condition (Zero-PHI).
 *
 * The document id is a hash of the normalized code, so a code is looked up
 * directly and can't be added twice. COMMUNITY_INVITE_CODE (optional) is
 * counted under the id "default".
 */

const crypto = require("node:crypto");

const DEFAULT_ID = "default";

function normalizeCode(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function codeId(value) {
  return crypto.createHash("sha256").update(normalizeCode(value)).digest("hex").slice(0, 32);
}

function envCode(env) {
  return normalizeCode(env.COMMUNITY_INVITE_CODE);
}

/** Returns the id of the active code that matches, or null. */
async function findActiveCode(db, input, env) {
  if (envCode(env) && codeId(input) === codeId(envCode(env))) return DEFAULT_ID;
  const id = codeId(input);
  const snap = await db.collection("community_codes").doc(id).get();
  return snap.exists && snap.data().active === true ? id : null;
}

async function anyActiveCode(db, env) {
  if (envCode(env)) return true;
  let found = false;
  (await db.collection("community_codes").get()).forEach((d) => {
    if (d.data().active === true) found = true;
  });
  return found;
}

module.exports = { DEFAULT_ID, normalizeCode, codeId, envCode, findActiveCode, anyActiveCode };
