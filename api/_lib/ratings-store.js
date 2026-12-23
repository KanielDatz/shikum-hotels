/**
 * Google ratings kept in Firestore, so a new deployment (which starts with an
 * empty CDN cache) reuses them instead of searching Google for every hotel.
 *
 * One server-only document, server_cache/google_ratings:
 *   ratings:       { [hotelId]: { rating, count, at } }  rating is null when Google has none
 *   nextAttemptAt: no searching before this time (ms). Doubles as a lock while a
 *                  search is running and as a pause after a failed one.
 * firestore.rules has no match for this collection, so browsers can't read or write it.
 */

const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const LOCK_MS = 2 * 60 * 1000;
const RETRY_MS = 3600 * 1000;

function createRatingsStore(db) {
  const ref = db.collection("server_cache").doc("google_ratings");
  return {
    /**
     * Reads the stored ratings and, if some are missing or old, reserves the search for this caller.
     * Returns { ratings, due: hotel ids to search now, waitMs: time until the next search is allowed, complete }.
     */
    claim(ids, now, canSearch) {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = (snap.exists && snap.data()) || {};
        const ratings = data.ratings || {};
        const stale = ids.filter((id) => !ratings[id] || now - ratings[id].at >= MAX_AGE_MS);
        const waitMs = Math.max(0, (data.nextAttemptAt || 0) - now);
        const due = canSearch && !waitMs ? stale : [];
        if (due.length) tx.set(ref, { nextAttemptAt: now + LOCK_MS }, { merge: true });
        return { ratings, due, waitMs, complete: !stale.length };
      });
    },

    /** Saves what was found. A failed round pauses searching for an hour. */
    save(found, now, failed) {
      const data = { nextAttemptAt: failed ? now + RETRY_MS : 0 };
      // An empty map in a merge write would erase every stored rating.
      if (Object.keys(found).length) data.ratings = found;
      return ref.set(data, { merge: true });
    },
  };
}

module.exports = { createRatingsStore, RETRY_MS };
