# External Reviews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show Google/TripAdvisor photos, ratings and review snippets (Booking as link) in each hotel modal, with community reviews kept first.

**Architecture:** Vercel serverless `api/external-reviews.js` aggregates Google Places API (New) and TripAdvisor Content API per hotel id; `api/place-photo.js` 302-redirects to a Google photo URL so the key stays server-side. `assets/app.js` fetches on modal open and renders a hero carousel plus a horizontal "what others say" strip.

**Tech Stack:** Node 20 (global fetch), node:test, vanilla JS, Leaflet (existing).

**Spec:** `docs/superpowers/specs/2026-12-18-external-reviews-design.md`

## Global Constraints
- Env vars: `GOOGLE_PLACES_API_KEY`, `TRIPADVISOR_API_KEY`. Never serialized to clients.
- Cache header on both endpoints: `public, s-maxage=86400, stale-while-revalidate=604800`.
- Missing key or upstream failure → source still returned with `status` and a search `url`; endpoint returns 200.
- All external text escaped via existing `escapeHtml`; URLs via `safeUrl`.

## Review Focus
- Unknown/non-numeric hotel id → 400/404, no upstream call.
- `place-photo` `name` param not matching `^places/[A-Za-z0-9_-]+/photos/[A-Za-z0-9_-]+$` → 400 (prevents key abuse as open proxy).
- Upstream throws/non-2xx → that source `status: "error"`, others unaffected.
- Hotel with `googlePlaceId` override → Place Details used, no text search.
- Modal closed/reopened on another hotel before fetch resolves → stale response not rendered into wrong hotel.

---

### Task 1: `api/external-reviews.js`
**Files:** Create `api/external-reviews.js`; Modify `vercel.json` (no-store only for `public-config`, `verify-member`); Test `tests/external-reviews.test.js`
**Produces:** `createExternalReviewsHandler({ env, fetchImpl, hotels }) -> (req,res)`; exported `buildSearchQuery(hotel) -> string`. Response JSON: `{ hotelId, google: Source, tripadvisor: Source, booking: { status:"link", url } }`, `Source = { status:"ok"|"link"|"not_found"|"error", url, rating?, count?, ranking?, summary?, photos?: [{ src, attribution, attributionUrl }], reviews?: [{ author, rating, text, date, url }] }`.
- [ ] Tests: 400 for bad id; 404 unknown id; no keys → google/tripadvisor `status:"link"` with search URLs and `booking.url` contains `booking.com`; google ok via mocked searchText → rating/count/summary/reviews/photos[0].src starts `/api/place-photo?name=`; `googlePlaceId` override hits `places/<id>` not `searchText`; TA flow search→details→reviews; google fetch throws → google `status:"error"`, tripadvisor still ok; key absent from serialized body.
- [ ] Implement, run `npm test`, commit.

### Task 2: `api/place-photo.js`
**Files:** Create `api/place-photo.js`; Test in `tests/external-reviews.test.js`
**Produces:** `createPlacePhotoHandler({ env, fetchImpl })`; calls `GET https://places.googleapis.com/v1/{name}/media?maxWidthPx=<w>&skipHttpRedirect=true`, 302 to `photoUri`.
- [ ] Tests: invalid name 400; no key 503; valid → 302 Location = photoUri, cache header set.
- [ ] Implement, test, commit.

### Task 3: Frontend
**Files:** Modify `assets/app.js` (`openHotelModal`, `render`), `index.html` (CSS)
- [ ] Modal order: hero carousel, contact, community reviews (heading with avg), review form, external strip, entitlement, description, pros/cons.
- [ ] `loadExternalReviews(hotel)` fetch with in-memory cache; guard on `activeModalHotel.id`; save `{rating,count,source}` to localStorage `shikum_ext_ratings_v1`; sidebar falls back to it.
- [ ] Verify in Chromium with mocked `/api/external-reviews` via Playwright route; screenshot; commit.

### Task 4: Docs
- [ ] README + `.env.example`: keys, cost note, override fields. Commit.
