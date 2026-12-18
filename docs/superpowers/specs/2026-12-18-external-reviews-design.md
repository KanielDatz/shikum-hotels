# External reviews, ratings and photos per hotel (short design)

## Intent
Every hotel card shows real photos, a rating and a review summary from Google Maps and TripAdvisor (Booking as a link), so no card is empty. Community reviews remain the primary, most prominent content.

## Goals
- Hero photo carousel (Google Places photos, attributed).
- Community reviews placed first in the hotel modal.
- "What others say" horizontal strip: Google card, TripAdvisor card, Booking link card.
- Sidebar shows an external rating when no community rating exists (from a client cache of hotels already opened).

## Non-goals / anti-goals
- No scraping. Booking has no public review API, so it is link-only.
- No storing Google photos/reviews in the repo (Places ToS); data is fetched live and CDN-cached briefly.
- API keys never reach the browser.

## Approaches
1. **Live serverless fetch with CDN caching (chosen):** `/api/external-reviews?id=` calls Places API (New) Text Search and TripAdvisor Content API; `/api/place-photo` redirects to Google photo media. ToS-compliant, always fresh, costs scale with distinct hotel opens per cache window.
2. Build-time snapshot into `data/`: cheapest at runtime but violates Places ToS for photos/reviews.
3. Links only: no keys needed, but cards stay empty.

## Decisions
- Env: `GOOGLE_PLACES_API_KEY`, `TRIPADVISOR_API_KEY`. Missing key → that source returns a search link only.
- Optional per-hotel overrides in `hotels.json`: `googlePlaceId`, `tripadvisorId` to fix wrong matches.
- Cache: `s-maxage=86400, stale-while-revalidate=604800` on both endpoints.
- Fetch only on modal open (not for every list card) to control API cost.
