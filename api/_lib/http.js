/**
 * Rejects unknown query parameters on CDN-cached endpoints. Every distinct
 * query string can be a separate cache entry, so without this anyone could
 * append ?x=1, ?x=2... and burn the daily Google quota.
 * Returns true (after sending 400) when the request was rejected.
 */
function rejectUnknownParams(req, res, allowed = []) {
  const extra = Object.keys(req.query || {}).filter((k) => !allowed.includes(k));
  if (!extra.length) return false;
  res.status(400).json({ error: "Unexpected query parameter" });
  return true;
}

module.exports = { rejectUnknownParams };
