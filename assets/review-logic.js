/**
 * Pure review-verification logic, shared by app.js / panels.js and unit tests.
 *
 * A review stores `authorVerified` as a snapshot of the author's community
 * verification status at posting time. Reviews written before unverified
 * reviewing existed have no such field; they were gated behind verification,
 * so a missing field counts as verified. Only an explicit `false` is
 * unverified.
 */

export function isAuthorVerified(review) {
  return Boolean(review) && review.authorVerified !== false;
}

export function isUnverifiedReview(review) {
  return Boolean(review) && review.authorVerified === false;
}

/**
 * Community score for a hotel: ONLY verified authors' reviews count toward
 * the average and the displayed count. Unverified reviews stay readable but
 * are excluded. Returns null when there are no verified reviews yet.
 */
export function communityScore(reviews) {
  const list = Array.isArray(reviews) ? reviews : [];
  const verified = list.filter(isAuthorVerified);
  if (!verified.length) return null;
  const sum = verified.reduce((acc, r) => acc + Number(r.rating || 0), 0);
  return {
    avg: (sum / verified.length).toFixed(1),
    count: verified.length,
    total: list.length,
    unverifiedCount: list.length - verified.length,
  };
}

/** Unverified reviews awaiting admin attention, newest first when dated. */
export function unverifiedQueue(reviews) {
  const list = (Array.isArray(reviews) ? reviews : []).filter(isUnverifiedReview);
  const time = (r) => {
    const t = r.createdAt && typeof r.createdAt.toDate === 'function'
      ? r.createdAt.toDate().getTime()
      : new Date(r.createdAt || 0).getTime();
    return Number.isNaN(t) ? 0 : t;
  };
  return list.sort((a, b) => time(b) - time(a));
}
