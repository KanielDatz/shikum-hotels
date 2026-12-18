# מפת מלונות הבראה — Shikum Hotels Community Map

> **מיזם קהילתי עצמאי:** אתר זה פותח על ידי הקהילה ולמען הקהילה בקוד פתוח, ו**אינו קשור, אינו מופעל ואינו ממומן על ידי משרד הביטחון או אגף השיקום**. המידע מבוסס על נתונים פומביים וחוות דעת גולשים, ואינו מחליף בדיקה רשמית מול אגף השיקום או חברות התיירות.

אתר מפה וביקורות אינטראקטיבי בעברית (RTL) המרכז את כל המלונות שבהם ניתן לממש זכאות לימי הבראה וחמי מרפא של אגף השיקום.

- **אתר חי:** https://shikum-hotels.vercel.app/
- [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/import?s=https://github.com/KanielDatz/shikum-hotels)

## תכונות עיקריות
- **מפה אינטראקטיבית של ישראל** (`Leaflet` + `MarkerCluster`) עם קידוד צבע לפי סוג אירוח וכפתורי סינון מהירים לפי סוגי זכאות ישירות על המפה.
- **סינון מתקדם:** חיפוש חופשי, אזור, בסיס אירוח, כשרות גלאט, חברת תיירות (`אשת טורס` / `השטיח המעופף`), סוגי זכאות ומסנן "חדש להזמנות".
- **ביקורות קהילה בזמן אמת (Firebase Auth + Firestore + Storage):**
  - התחברות עם Google Sign-In.
  - **אימות קהילתי ללא איסוף PHI/תעודות (`/api/verify-member`):** קוד הזמנה קהילתי + שאלת סינון קהילתית המאומתים בשרת באמצעות Firebase Admin SDK (לעולם לא מבקשים ת"ז, תעודת נכה או מסמכים רפואיים).
  - העלאת עד 4 תמונות דחוסות לכל ביקורת.
  - **Fallback אוטומטי ל-`localStorage`:** אם משתני Firebase טרם הוגדרו ב-Vercel, האתר ממשיך לעבוד חלק במצב תצוגה מקומי.

- **ביקורות Google:** תמונות, דירוג, סיכום וקטעי ביקורות מ-Google Maps. ביקורות הקהילה מוצגות ראשונות. דירוג Google מוצג גם בכל כרטיס ברשימה.
- **שהייה מאומתת:** חבר קהילה לוחץ "אני במלון עכשיו" כשהוא במלון, והשרת בודק שהוא עד ~300 מ' מהמלון (המיקום עצמו לא נשמר). מנהל יכול גם לאשר שהייה ידנית. ביקורות של שהייה מאומתת מסומנות ✓ ומוצגות ראשונות. לכל ביקורת חודש שהייה, ביקורת אחת לכל משתמש לכל מלון, וכפתור דיווח.
- **הביקורות שלי:** כל משתמש רואה, עורך ומוחק את הביקורות שלו, ועוקב אחרי הפניות שלו.
- **תיבת פניות:** דיווח על אי-דיוק, מלון שהצטרף או ירד מהרשימה (מכפתור "פנייה", מכרטיס המלון או מהפוטר).
- **פאנל ניהול** (למשתמשים עם `role: "admin"`): טיפול בפניות (סטטוס ותשובה), דיווחים על ביקורות, אימות/ביטול שהייה ומחיקת ביקורות.

## מבנה הפרויקט
- [`index.html`](./index.html) + [`assets/app.js`](./assets/app.js) — אפליקציית ה-Web הטוענת את [`data/hotels.json`](./data/hotels.json) כמקור האמת.
- [`api/public-config.js`](./api/public-config.js) — Vercel Serverless Function המחזיר רק את מפתחות הקונפיגורציה הציבוריים של Firebase.
- [`api/verify-member.js`](./api/verify-member.js) — Vercel Serverless Function לאימות קהילתי (Gatekeeper) וכתיבת `verified: true` ב-Firestore באמצעות Firebase Admin SDK.
- [`api/external-reviews.js`](./api/external-reviews.js) — דירוג, ביקורות ותמונות מ-Google Places API (New) לכל מלון (`?id=`), עם Cache של יממה ב-CDN.
- [`api/place-photo.js`](./api/place-photo.js) — מפנה לתמונת Google בלי לחשוף את מפתח ה-API.
- [`api/google-ratings.js`](./api/google-ratings.js) — דירוג Google לכל המלונות, עם Cache של שבוע.
- [`api/checkin.js`](./api/checkin.js) — אימות שהייה לפי מיקום. [`api/admin-verify-stay.js`](./api/admin-verify-stay.js) — אימות שהייה ידני ע"י מנהל.
- [`assets/panels.js`](./assets/panels.js) — "הביקורות שלי", תיבת הפניות ופאנל הניהול.
- [`firebase/`](./firebase/) — חוקי אבטחה ל-Firestore (`firestore.rules`), חוקי Storage (`storage.rules`) ו-`firebase.json`.
- [`vercel.json`](./vercel.json) — Security Headers והגדרות פריסה ל-Vercel.

## הגדרת Firebase + Vercel לפרודקשן
1. **ב-Firebase Console:**
   - הפעילו **Authentication → Sign-in method → Google** והוסיפו את הדומיין `shikum-hotels.vercel.app` תחת *Authorized domains*.
   - צרו **Firestore Database** ופרסו את [`firebase/firestore.rules`](./firebase/firestore.rules).
   - הפעילו **Firebase Storage** ופרסו את [`firebase/storage.rules`](./firebase/storage.rules).
   - צרו **Service Account** (Project Settings → Service Accounts → Generate new private key).
2. **ב-Vercel Project Settings → Environment Variables** (ראו [`.env.example`](./.env.example)):
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_STORAGE_BUCKET`
   - `VITE_FIREBASE_MESSAGING_SENDER_ID`
   - `VITE_FIREBASE_APP_ID`
   - `FIREBASE_SERVICE_ACCOUNT` (מחרוזת ה-JSON של ה-Service Account או קידוד Base64 שלה)
   - `COMMUNITY_INVITE_CODE` (קוד ההזמנה הקהילתי שמופץ בקבוצות הסגורות)
   - `GOOGLE_PLACES_API_KEY` (הפעילו "Places API (New)" והגבילו את המפתח ל-API הזה בלבד, ללא הגבלת אתרים)
   - אם מלון מזוהה לא נכון, הוסיפו ב-`data/hotels.json` את `googlePlaceId` שלו.
3. **הגדרת מנהלים:** ב-Firestore, במסמך `users/{uid}` של המשתמש, הוסיפו שדה `role` מסוג string עם הערך `admin` (ה-uid מופיע ב-Authentication → Users). רק מה-Console אפשר להגדיר מנהל; משתמשים לא יכולים לשנות את השדה הזה בעצמם.
4. בכל שינוי ב-[`firebase/firestore.rules`](./firebase/firestore.rules) יש לפרוס אותו מחדש (Firestore → Rules → הדבקה → Publish, או `firebase deploy --only firestore:rules`).
5. בצעו **Redeploy** ב-Vercel — האתר יעבור אוטומטית ממצב תצוגה מקומי למצב ענן Firebase מלא.

## הרצה ובדיקות מקומיות
```bash
npm test
python3 -m http.server 8080
```
