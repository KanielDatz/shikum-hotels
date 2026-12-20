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
  - **שני מסלולי ביקורת:** כל משתמש מחובר עם Google יכול לכתוב ביקורת מיד, גם בלי אימות. ביקורת כזו מתפרסמת מיד, מסומנת **״ביקורת לא מאומתת״** (`authorVerified: false` על מסמך הביקורת), ואינה נכללת בציון הקהילה.
  - **אימות קהילתי אופציונלי, ללא איסוף PHI/תעודות (`/api/verify-member`):** קוד הזמנה קהילתי (סעיף מתקפל בחלון האימות, לא שער מרכזי) + שאלת סינון, מאומתים בשרת באמצעות Firebase Admin SDK (לעולם לא מבקשים ת"ז, תעודת נכה או מסמכים רפואיים). ביקורות של חברים מאומתים מסומנות כמאומתות ורק הן נכללות ב**ציון הקהילה (מאומתים בלבד)**; אימות מאוחר (קוד או מנהל) הופך גם ביקורות קודמות למאומתות.
  - **תור בדיקה למנהלים:** ביקורות לא מאומתות מופיעות בפאנל הניהול בלשונית ״לא מאומתות״ עם מונה על כפתור הניהול. מנהל יכול לפנות לכותב במייל (הכתובת נשמרת רק ב־`users/{uid}`, הנגיש לבעל החשבון ולמנהלים — לעולם לא על מסמך הביקורת הציבורי), לאמת את המשתמש (`/api/admin-verify-member`) או למחוק את הביקורת. אין תשתית שליחת מייל בשרת; התור בתוך האתר הוא ההתראה.
  - העלאת עד 4 תמונות דחוסות לכל ביקורת.
  - **Fallback אוטומטי ל-`localStorage`:** אם משתני Firebase טרם הוגדרו ב-Vercel, האתר ממשיך לעבוד חלק במצב תצוגה מקומי.

- **ביקורות Google:** תמונות, דירוג, סיכום וקטעי ביקורות מ-Google Maps. ביקורות הקהילה מוצגות ראשונות. דירוג Google מוצג גם בכל כרטיס ברשימה.
- **שהייה מאומתת:** חבר קהילה לוחץ "אני במלון עכשיו" כשהוא במלון, והשרת בודק שהוא עד ~300 מ' מהמלון (המיקום עצמו לא נשמר). מנהל יכול גם לאשר שהייה ידנית. ביקורות של שהייה מאומתת מסומנות ✓ ומוצגות ראשונות. לכל ביקורת חודש שהייה, ביקורת אחת לכל משתמש לכל מלון, וכפתור דיווח.
- **הביקורות שלי:** כל משתמש רואה, עורך ומוחק את הביקורות שלו, ועוקב אחרי הפניות שלו.
- **תיבת פניות:** דיווח על אי-דיוק, מלון שהצטרף או ירד מהרשימה (מכפתור "פנייה", מכרטיס המלון או מהפוטר).
- **פאנל ניהול** (למשתמשים עם `role: "admin"`): תור ביקורות לא מאומתות (פנייה לכותב במייל, אימות משתמש, מחיקה), טיפול בפניות (סטטוס ותשובה), דיווחים על ביקורות, אימות/ביטול שהייה ומחיקת ביקורות.

## מבנה הפרויקט
- [`index.html`](./index.html) + [`assets/app.js`](./assets/app.js) — אפליקציית ה-Web הטוענת את [`data/hotels.json`](./data/hotels.json) כמקור האמת.
- [`api/public-config.js`](./api/public-config.js) — Vercel Serverless Function המחזיר רק את מפתחות הקונפיגורציה הציבוריים של Firebase.
- [`api/verify-member.js`](./api/verify-member.js) — Vercel Serverless Function לאימות קהילתי (Gatekeeper) וכתיבת `verified: true` ב-Firestore באמצעות Firebase Admin SDK.
- [`api/external-reviews.js`](./api/external-reviews.js) — דירוג, ביקורות ותמונות מ-Google Places API (New) לכל מלון (`?id=`), עם Cache של יממה ב-CDN.
- [`api/place-photo.js`](./api/place-photo.js) — מפנה לתמונת Google בלי לחשוף את מפתח ה-API.
- [`api/google-ratings.js`](./api/google-ratings.js) — דירוג Google לכל המלונות, עם Cache של שבוע.
- [`api/checkin.js`](./api/checkin.js) — אימות שהייה לפי מיקום. [`api/admin-verify-stay.js`](./api/admin-verify-stay.js) — אימות שהייה ידני ע"י מנהל. [`api/admin-verify-member.js`](./api/admin-verify-member.js) — אימות חבר קהילה ע"י מנהל, כולל הפיכת ביקורותיו הקודמות למאומתות.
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
4. בכל שינוי ב-[`firebase/firestore.rules`](./firebase/firestore.rules) יש לפרוס אותו מחדש (Firestore → Rules → הדבקה → Publish, או `firebase deploy --only firestore:rules`). **חשוב:** ביקורות לא מאומתות יעבדו בפרודקשן רק אחרי פריסת החוקים המעודכנים — עד אז החוקים הישנים עדיין חוסמים יצירת ביקורת בלי אימות. חוקי ה־Storage כבר מאפשרים העלאת תמונות לכל משתמש מחובר בתיקייה שלו, ולכן גם לא מאומתים יכולים לצרף תמונות.
5. בצעו **Redeploy** ב-Vercel — האתר יעבור אוטומטית ממצב תצוגה מקומי למצב ענן Firebase מלא.

## הרצה ובדיקות מקומיות
```bash
npm test
python3 -m http.server 8080
```


## מתיחת פנים, מיתוג ו־SEO (בראנץ׳ `ui-ux-facelift`)
- **UX:** רשימה קודם במובייל עם מעבר רשימה/מפה, מפה שמתמקדת בתוצאות הסינון, סינון זכאות אחד (צ׳יפס) עם תוויות, ״נקה סינון״, מיון, מצב ריק ברור, כרטיסים נגישים למקלדת, טיפוגרפיה גדולה וניגודיות משופרת, סגירת מודאלים ב־Esc.
- **שיתוף וקישורים ישירים:** `?hotel=<id>` פותח מלון ספציפי, הסינון נשמר בכתובת, כפתורי שיתוף WhatsApp והעתקת קישור.
- **שקיפות אימות וביקורות:** גלישה וקריאה פתוחות בלי התחברות. לפני כל שער התחברות מוסברים שלושת השלבים (Google → אימות קהילתי חד־פעמי בקוד הזמנה מהקבוצות הסגורות → כתיבת ביקורת), מה נשמר ומה לעולם לא מבקשים (ת״ז/תעודת נכה/מידע רפואי). המשתמש חוזר למלון ולטופס שמהם התחיל. ביקורות של חברים מאומתים מתפרסמות מיד (אין תור אישור), ביקורת אחת למשתמש למלון, עריכה/מחיקה ב״הביקורות שלי״, דיווח על ביקורת חשודה, ותג שהייה מאומתת (מיקום נבדק עד כ־300 מ׳ ברגע הלחיצה ולא נשמר).
- **מיתוג:** לוגו SVG נבחר (ענף עלי זית לבן בסיכת מפה טורקיז, שמש זהובה וגלים), `favicon.svg`, באנרי שיתוף SVG וחלופות לוגו — ראו [`docs/branding/README.md`](./docs/branding/README.md). גרסאות PNG מרונדרות מחוץ לריפו עד שיימצא נתיב לקבצים בינאריים; `og:image` מצביע בינתיים על ה־SVG שבריפו.
- **SEO:** כותרת/תיאור בעברית, canonical, Open Graph/Twitter, JSON-LD, `robots.txt` ו־`sitemap.xml` (דף הבית + קישור ישיר לכל מלון).
- **מקור נתונים:** קבוע `DATA_LAST_UPDATED` ב־`assets/app.js` — יש למלא תאריך מאומת כשהרשימה נבדקת מול פרסומי אגף השיקום. ריק = האתר אומר במפורש שטרם הוזן תאריך.

## מידע נגישות למלון (אופציונלי)
אפשר להוסיף לכל מלון ב־`data/hotels.json` אובייקט `accessibility`. שדה חסר מוצג כ״טרם נאסף״ — אין להמציא נתונים; למלא רק ממקור מאומת או מחוויית קהילה מאושרת.

```json
"accessibility": {
  "accessibleRooms": true,
  "accessibleBathroom": "מקלחת עם מאחזים וכיסא",
  "poolAccess": false,
  "accessibleParking": true,
  "stepFreeAccess": true,
  "distanceToBeachOrTreatment": "כ־200 מטר לחוף, שביל סלול"
}
```

ערכים אפשריים לכל שדה: `true` / `false` / מחרוזת קצרה בעברית.
