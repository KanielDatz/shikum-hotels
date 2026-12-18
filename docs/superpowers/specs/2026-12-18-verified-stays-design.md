# Verified stays + Google rating on every card (short design)

## Intent
Readers should know which community reviews come from people who actually stayed at the hotel. Unverified reviews stay allowed but are marked; verified ones get a badge and sort first. Every hotel card also shows its Google rating next to the community rating.

## Goals
- Stay verification without documents (zero-PHI): GPS check-in at the hotel, or manual grant by an admin.
- Badge "שהייה מאומתת" on reviews whose author has a verified stay at that hotel.
- Required stay month on new reviews; one review per user per hotel; "report review" button.
- Google rating on all list cards (weekly CDN cache).

## Non-goals / anti-goals
- No upload of vouchers, IDs or medical documents.
- No storing user coordinates. Only the outcome (verified / not) is stored.
- Not spoof-proof: GPS can be faked; this raises the bar for verified community members only.

## Approaches
1. **GPS check-in + admin grant, labels not blocking (chosen, user approved).**
2. Voucher upload reviewed by admin: strongest proof, but collects names/ID numbers (conflicts with zero-PHI).
3. Block unverified reviews: cleanest signal but leaves the site empty early on.

## Decisions
- `stays/{uid}_{hotelId}` written only by server (Admin SDK): `{userId, hotelId, method: 'gps'|'admin', verifiedAt, grantedBy?}`. Public read.
- `POST /api/checkin {hotelId, lat, lng, accuracy}`: verified member only; target = Google Places location of the hotel (fallback: hotels.json coords with a wider radius). Accept within 300 m + min(accuracy, 150 m); fallback radius 2 km.
- `POST /api/admin-verify-stay {userId, hotelId, revoke?}`: caller must have `users/{uid}.role == 'admin'` (set manually in Firebase console).
- `GET /api/google-ratings`: `{ratings: {id: {rating, count}}}` for all hotels, `s-maxage=604800`.
- Reviews: doc id `{uid}_{hotelId}`, field `stayMonth` (`YYYY-MM`), enforced in Firestore rules. `reports/{reviewId}_{uid}` create-only for signed-in users, admin read.
