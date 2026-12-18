/**
 * Vercel Serverless Function: POST /api/checkin
 * Body: { hotelId, lat, lng, accuracy }
 *
 * GPS stay verification. A verified community member standing at the hotel
 * gets stays/{uid}_{hotelId} = { method: "gps" }. The coordinates are only
 * compared, never stored.
 */

const { getFirebaseAdmin, parseBody, authenticate, serverTimestamp } = require("./_lib/firebase");
const { lookupGooglePlace, cleanKey } = require("./external-reviews");

const BASE_RADIUS_M = 300;
const MAX_ACCURACY_BONUS_M = 150;
const FALLBACK_RADIUS_M = 2000; // hotels.json coords may be town centers

function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function hotelTarget(hotel, env, fetchImpl) {
  const key = cleanKey(env.GOOGLE_PLACES_API_KEY);
  if (key) {
    try {
      const place = await lookupGooglePlace({ hotel, key, fetchImpl, fields: ["location"] });
      const loc = place && place.location;
      if (loc && typeof loc.latitude === "number" && typeof loc.longitude === "number") {
        return { lat: loc.latitude, lng: loc.longitude, radius: BASE_RADIUS_M };
      }
    } catch (err) {
      console.warn("checkin: Google location lookup failed:", err && err.message);
    }
  }
  if (typeof hotel.lat === "number" && typeof hotel.lng === "number") {
    return { lat: hotel.lat, lng: hotel.lng, radius: FALLBACK_RADIUS_M };
  }
  return null;
}

function createCheckinHandler({ getAdmin = getFirebaseAdmin, env = process.env, fetchImpl = globalThis.fetch, hotels } = {}) {
  const list = hotels || require("../data/hotels.json");
  const byId = new Map(list.map((h) => [Number(h.id), h]));

  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const ctx = await authenticate(req, res, getAdmin, env);
    if (!ctx) return;
    if (ctx.user.verified !== true) {
      return res.status(403).json({ error: "יש להשלים אימות קהילתי לפני אימות שהייה." });
    }

    const body = parseBody(req);
    if (!body) return res.status(400).json({ error: "בקשה לא תקינה." });
    const hotelId = Number(body.hotelId);
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const accuracy = Math.max(0, Number(body.accuracy) || 0);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return res.status(400).json({ error: "מיקום לא תקין." });
    }
    const hotel = byId.get(hotelId);
    if (!hotel) return res.status(404).json({ error: "המלון לא נמצא." });

    const target = await hotelTarget(hotel, env, fetchImpl);
    if (!target) return res.status(503).json({ error: "אין מיקום ידוע למלון זה. פנו למנהל לאימות ידני." });

    const dist = distanceMeters(lat, lng, target.lat, target.lng);
    const allowed = target.radius + Math.min(accuracy, MAX_ACCURACY_BONUS_M);
    if (dist > allowed) {
      return res.status(422).json({
        verified: false,
        distanceMeters: Math.round(dist),
        error: `נראה שאתם במרחק של כ-${dist >= 1000 ? `${(dist / 1000).toFixed(1)} ק"מ` : `${Math.round(dist)} מ'`} מהמלון. האימות אפשרי רק מתוך המלון או סמוך אליו.`,
      });
    }

    await ctx.db.collection("stays").doc(`${ctx.uid}_${hotelId}`).set({
      userId: ctx.uid,
      hotelId,
      method: "gps",
      verifiedAt: serverTimestamp(ctx.admin),
    });
    return res.status(200).json({ verified: true, message: "השהייה שלכם במלון אומתה! ביקורות שלכם על המלון יסומנו כמאומתות." });
  };
}

const defaultHandler = (req, res) => createCheckinHandler()(req, res);
module.exports = defaultHandler;
module.exports.createCheckinHandler = createCheckinHandler;
module.exports.distanceMeters = distanceMeters;
