// העתיקו קובץ זה ל-firebase-config.js ומלאו את פרטי הפרויקט שלכם מ-Firebase Console
export const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.appspot.com",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID"
};

// קוד הזמנה קהילתי התחלתי (מומלץ לנהל בהמשך ב-Firestore collection בשם 'config/gatekeeper' או Cloud Function)
export const COMMUNITY_INVITE_HINT = "ניתן לקבל קוד כניסה בקבוצות הזכאים הסגורות";
