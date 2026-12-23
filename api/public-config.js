/**
 * Vercel Serverless Function: GET /api/public-config
 *
 * Returns ONLY public Firebase Web App config keys (never secrets) and
 * public gatekeeper UX hints from Vercel Environment Variables.
 */

function readPublicConfig(env = process.env) {
  const firebase = {
    apiKey: env.VITE_FIREBASE_API_KEY || env.FIREBASE_API_KEY || "",
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || env.FIREBASE_AUTH_DOMAIN || "",
    projectId: env.VITE_FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID || "",
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || env.FIREBASE_STORAGE_BUCKET || "",
    messagingSenderId:
      env.VITE_FIREBASE_MESSAGING_SENDER_ID || env.FIREBASE_MESSAGING_SENDER_ID || "",
    appId: env.VITE_FIREBASE_APP_ID || env.FIREBASE_APP_ID || "",
  };

  const configured = Boolean(firebase.apiKey && firebase.authDomain && firebase.projectId);

  return {
    configured,
    firebase: configured ? firebase : null,
    // /api/review-photo needs both a Vercel Blob store and Firebase Admin
    photoUploads: Boolean((env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID) && env.FIREBASE_SERVICE_ACCOUNT),
    gatekeeper: {
      inviteHint:
        env.COMMUNITY_INVITE_HINT ||
        "ניתן לקבל קוד כניסה בקבוצות הזכאים הסגורות (וואטסאפ / טלגרם)",
      screeningQuestion:
        env.COMMUNITY_SCREENING_QUESTION ||
        "ציינו שם של אחת משתי חברות התיירות המורשות להזמנת ימי הבראה",
    },
  };
}

function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "no-store, max-age=0");
  return res.status(200).json(readPublicConfig(process.env));
}

handler.readPublicConfig = readPublicConfig;
module.exports = handler;
