const test = require("node:test");
const assert = require("node:assert/strict");

test("community score counts only verified authors; legacy reviews count as verified", async () => {
  const { communityScore, isAuthorVerified, isUnverifiedReview } = await import("../assets/review-logic.js");

  assert.equal(isAuthorVerified({ authorVerified: true }), true);
  assert.equal(isAuthorVerified({}), true); // legacy, was gated
  assert.equal(isAuthorVerified({ authorVerified: false }), false);
  assert.equal(isUnverifiedReview({ authorVerified: false }), true);
  assert.equal(isUnverifiedReview({}), false);

  const score = communityScore([
    { rating: 5, authorVerified: true },
    { rating: 3 }, // legacy
    { rating: 1, authorVerified: false }, // excluded
    { rating: 1, authorVerified: false }, // excluded
  ]);
  assert.deepEqual(score, { avg: "4.0", count: 2, total: 4, unverifiedCount: 2 });

  // Only unverified reviews -> no community score at all.
  assert.equal(communityScore([{ rating: 5, authorVerified: false }]), null);
  assert.equal(communityScore([]), null);
});

test("unverified queue returns only explicit unverified reviews, newest first", async () => {
  const { unverifiedQueue } = await import("../assets/review-logic.js");
  const q = unverifiedQueue([
    { id: "a", authorVerified: false, createdAt: "2026-12-01T00:00:00Z" },
    { id: "b", authorVerified: true, createdAt: "2026-12-03T00:00:00Z" },
    { id: "c", authorVerified: false, createdAt: "2026-12-05T00:00:00Z" },
    { id: "d" },
  ]);
  assert.deepEqual(q.map((r) => r.id), ["c", "a"]);
});
