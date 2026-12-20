/**
 * Vercel Serverless Function: POST /api/admin-verify-member
 * Body: { userId }
 *
 * Lets an admin (users/{uid}.role == "admin") verify a community member who
 * reviewed without an invite code: sets users/{userId}.verified = true and
 * flips authorVerified to true on all of that user's reviews, so they are
 * labeled verified and enter the community score.
 */

const { getFirebaseAdmin, parseBody, authenticate, serverTimestamp } = require("./_lib/firebase");

function createAdminVerifyMemberHandler({ getAdmin = getFirebaseAdmin, env = process.env } = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const ctx = await authenticate(req, res, getAdmin, env);
    if (!ctx) return;
    if (ctx.user.role !== "admin") return res.status(403).json({ error: "פעולה זו מותרת למנהלים בלבד." });

    const body = parseBody(req);
    if (!body) return res.status(400).json({ error: "בקשה לא תקינה." });
    const userId = String(body.userId || "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
      return res.status(400).json({ error: "משתמש לא תקין." });
    }

    await ctx.db
      .collection("users")
      .doc(userId)
      .set(
        { verified: true, verifiedBy: "admin", verifiedAt: serverTimestamp(ctx.admin) },
        { merge: true }
      );

    const snap = await ctx.db.collection("reviews").where("userId", "==", userId).get();
    let updated = 0;
    const batch = ctx.db.batch();
    snap.forEach((doc) => {
      if (doc.data().authorVerified !== true) {
        batch.update(doc.ref, { authorVerified: true });
        updated += 1;
      }
    });
    if (updated) await batch.commit();

    return res.status(200).json({ verified: true, reviewsUpdated: updated });
  };
}

const defaultHandler = (req, res) => createAdminVerifyMemberHandler()(req, res);
module.exports = defaultHandler;
module.exports.createAdminVerifyMemberHandler = createAdminVerifyMemberHandler;
