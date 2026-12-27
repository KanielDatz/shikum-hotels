# מפת מלונות הבראה — Shikum Hotels Community Map

> **מיזם קהילתי עצמאי:** אתר זה פותח על ידי הקהילה ולמען הקהילה בקוד פתוח, ו**אינו קשור, אינו מופעל ואינו ממומן על ידי משרד הביטחון או אגף השיקום**. המידע מבוסס על נתונים פומביים וחוות דעת גולשים, ואינו מחליף בדיקה רשמית מול אגף השיקום או חברות התיירות.

אתר מפה וביקורות אינטראקטיבי בעברית (RTL) המרכז את כל המלונות שבהם ניתן לממש זכאות לימי הבראה וחמי מרפא של אגף השיקום.

- **אתר חי:** https://shikum-hotels.vercel.app/
- [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/import?s=https://github.com/KanielDatz/shikum-hotels)

## תכונות עיקריות
- **מפה אינטראקטיבית של ישראל** (`Leaflet` + `MarkerCluster`) עם קידוד צבע לפי סוג אירוח וכפתורי סינון מהירים לפי סוגי זכאות ישירות על המפה.
- **סינון מתקדם:** חיפוש חופשי, אזור, בסיס אירוח, כשרות גלאט, חברת תיירות (`אשת טורס` / `השטיח המעופף`), סוגי זכאות ומסנן "חדש להזמנות". אפשר לבחור כמה אפשרויות בכל מסנן.
- **הזמנה:** לחיצה על שם הספק מציגה קישור לאזור האישי, טלפון, מייל ועמוד המלון באתר אגף השיקום ([`assets/agencies.mjs`](./assets/agencies.mjs)).
- **ביקורות קהילה בזמן אמת (Firebase Auth + Firestore):**
  - התחברות עם Google Sign-In.
  - **אימות קהילתי ללא איסוף PHI/תעודות (`/api/verify-member`):** קוד הזמנה קהילתי + שאלת סינון קהילתית המאומתים בשרת באמצעות Firebase Admin SDK (לעולם לא מבקשים ת"ז, תעודת נכה או מסמכים רפואיים). מנהלים מגדירים קוד לכל קהילה ורואים כמה הצטרפו מכל אחת ([`api/admin-codes.js`](./api/admin-codes.js)); לא נשמר באיזה קוד השתמש כל חבר.
  - עד 4 תמונות דחוסות לכל ביקורת, נשמרות ב-Vercel Blob ([`api/review-photo.js`](./api/review-photo.js)). מופיע רק כשמוגדרים Blob ו-`FIREBASE_SERVICE_ACCOUNT`; אם ההעלאה נכשלת אפשר לפרסם בלי תמונות.
  - **Fallback אוטומטי ל-`localStorage`:** אם משתני Firebase טרם הוגדרו ב-Vercel, האתר ממשיך לעבוד חלק במצב תצוגה מקומי.

- **צפו ב:** כפתורי לוגו ל-Google Maps, ‏Booking.com ו-Tripadvisor בכל מלון, בחלון צף במחשב ובקישור רגיל בטלפון ([`assets/view-links.mjs`](./assets/view-links.mjs)). קישורים בלבד, בלי נתונים מהאתרים.
- **ביקורות Google:** תמונות, דירוג, סיכום וקטעי ביקורות מ-Google Maps. ביקורות הקהילה מוצגות ראשונות. דירוג Google מוצג גם בכל כרטיס ברשימה.
- **שהייה מאומתת:** חבר קהילה לוחץ "אני במלון עכשיו" כשהוא במלון, והשרת בודק שהוא עד ~300 מ' מהמלון (המיקום עצמו לא נשמר). מנהל יכול גם לאשר שהייה ידנית. ביקורות של שהייה מאומתת מסומנות ✓ ומוצגות ראשונות. לכל ביקורת חודש שהייה, ביקורת אחת לכל משתמש לכל מלון, וכפתור דיווח.
- **הביקורות שלי:** כל משתמש רואה, עורך ומוחק את הביקורות שלו, ועוקב אחרי הפניות שלו.
- **הרשימה שלי:** משתמש מחובר מסמן מלונות כ"מועדפים" או "רוצה לבקר" וכותב הערה לעצמו. רק הוא יכול לקרוא אותם (`saved/{uid}_{hotelId}` ב-Firestore), גם מנהלים לא ([`assets/saved.mjs`](./assets/saved.mjs)).
- **תיבת פניות:** דיווח על אי-דיוק, מלון שהצטרף או ירד מהרשימה (מכפתור "פנייה", מכרטיס המלון או מהפוטר).
- **פאנל ניהול** (למשתמשים עם `role: "admin"`): טיפול בפניות (סטטוס ותשובה), דיווחים על ביקורות, אימות/ביטול שהייה ומחיקת ביקורות.

## מבנה הפרויקט
- [`index.html`](./index.html) + [`assets/app.js`](./assets/app.js) — אפליקציית ה-Web הטוענת את [`data/hotels.json`](./data/hotels.json) כמקור האמת.
- [`api/public-config.js`](./api/public-config.js) — Vercel Serverless Function המחזיר רק את מפתחות הקונפיגורציה הציבוריים של Firebase.
- [`api/verify-member.js`](./api/verify-member.js) — Vercel Serverless Function לאימות קהילתי (Gatekeeper) וכתיבת `verified: true` ב-Firestore באמצעות Firebase Admin SDK.
- [`api/external-reviews.js`](./api/external-reviews.js) — דירוג, ביקורות ותמונות מ-Google Places API (New) לכל מלון (`?id=`), עם Cache של חודש ב-CDN (כל Deployment מתחיל Cache חדש).
- [`api/place-photo.js`](./api/place-photo.js) — מפנה לתמונת Google בלי לחשוף את מפתח ה-API.
- [`api/google-ratings.js`](./api/google-ratings.js) — דירוג Google לכל המלונות. הדירוגים נשמרים ב-Firestore ל-30 יום (`server_cache/google_ratings`, דורש `FIREBASE_SERVICE_ACCOUNT`), כך ש-Deployment חדש לא מחפש אותם שוב. Preview אף פעם לא מחפש. [`api/verified-stays.js`](./api/verified-stays.js) — רשימת השהיות המאומתות שיש להן ביקורת, עבור התג הציבורי.
- [`api/checkin.js`](./api/checkin.js) — אימות שהייה לפי מיקום. [`api/admin-verify-stay.js`](./api/admin-verify-stay.js) — אימות שהייה ידני ע"י מנהל.
- [`assets/panels.js`](./assets/panels.js) — "הביקורות שלי", תיבת הפניות ופאנל הניהול.
- [`firebase/`](./firebase/) — חוקי אבטחה ל-Firestore (`firestore.rules`) ו-`firebase.json`.
- [`vercel.json`](./vercel.json) — Security Headers והגדרות פריסה ל-Vercel.

## הגדרת Firebase + Vercel לפרודקשן
1. **ב-Firebase Console:**
   - הפעילו **Authentication → Sign-in method → Google** והוסיפו את הדומיין `shikum-hotels.vercel.app` תחת *Authorized domains*.
   - צרו **Firestore Database** ופרסו את [`firebase/firestore.rules`](./firebase/firestore.rules).
   - צרו **Service Account** (Project Settings → Service Accounts → Generate new private key).
2. **ב-Vercel Project Settings → Environment Variables** (ראו [`.env.example`](./.env.example)):
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_STORAGE_BUCKET`
   - `VITE_FIREBASE_MESSAGING_SENDER_ID`
   - `VITE_FIREBASE_APP_ID`
   - `FIREBASE_SERVICE_ACCOUNT` (מחרוזת ה-JSON של ה-Service Account או קידוד Base64 שלה)
   - `COMMUNITY_INVITE_CODE` (לא חובה: קוד כללי אחד. קודים לכל קהילה מגדירים בפאנל הניהול, בלשונית "קודים")
   - תמונות בביקורות (לא חובה): בלשונית **Storage** של הפרויקט ב-Vercel צרו **Blob store** בגישת **Public** וחברו אותו לפרויקט. המשתנים נוספים אוטומטית.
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


## מתיחת פנים, מיתוג ו־SEO (בראנץ׳ `ui-ux-facelift`)
- **UX:** מפה כברירת מחדל במובייל עם מעבר רשימה/מפה, מפה שמתמקדת בתוצאות הסינון, סינון זכאות אחד (צ׳יפס) עם תוויות, ״נקה סינון״, מיון, מצב ריק ברור, כרטיסים נגישים למקלדת, טיפוגרפיה גדולה וניגודיות משופרת, סגירת מודאלים ב־Esc.
- **שיתוף וקישורים ישירים:** `?hotel=<id>` פותח מלון ספציפי, הסינון נשמר בכתובת, כפתורי שיתוף WhatsApp והעתקת קישור.
- **שקיפות אימות וביקורות:** גלישה וקריאה פתוחות בלי התחברות. לפני כל שער התחברות מוסברים שלושת השלבים (Google → אימות קהילתי חד־פעמי בקוד הזמנה מהקבוצות הסגורות → כתיבת ביקורת), מה נשמר ומה לעולם לא מבקשים (ת״ז/תעודת נכה/מידע רפואי). המשתמש חוזר למלון ולטופס שמהם התחיל. ביקורות של חברים מאומתים מתפרסמות מיד (אין תור אישור), ביקורת אחת למשתמש למלון, עריכה/מחיקה ב״הביקורות שלי״, דיווח על ביקורת חשודה, ותג שהייה מאומתת (מיקום נבדק עד כ־300 מ׳ ברגע הלחיצה ולא נשמר).
- **מיתוג:** לוגו SVG נבחר (ענף עלי זית לבן בסיכת מפה טורקיז, שמש זהובה וגלים), `favicon.svg`, באנרי שיתוף SVG וחלופות לוגו — ראו [`docs/branding/README.md`](./docs/branding/README.md). `og:image` מוגש כ־PNG מ־[`api/og-image.js`](./api/og-image.js).
- **SEO:** כותרת/תיאור בעברית, canonical, Open Graph/Twitter, JSON-LD, `robots.txt` ו־`sitemap.xml` (דף הבית + קישור ישיר לכל מלון).
- **מקור נתונים:** קבוע `DATA_LAST_UPDATED` ב־`assets/app.js` — יש למלא תאריך מאומת כשהרשימה נבדקת מול פרסומי אגף השיקום. ריק = האתר אומר במפורש שטרם הוזן תאריך.

## מידע נגישות למלון
אובייקט `accessibility` בכל מלון ב־`data/hotels.json`, מתוך סעיף "נגישות" בעמוד המלון באתר אגף השיקום (`infoUrl`), בנוסח המקור. שדה שהמקור לא מציין לא נשמר ולא מוצג. אין להמציא נתונים.

```json
"accessibility": {
  "accessibleRooms": true,
  "accessibleShower": "יש ב-3 חדרים נגישים",
  "accessibleToilet": true,
  "accessibleBalcony": false,
  "poolAccess": "מעלון",
  "accessibleParking": true
}
```

שדות נוספים: `elevator`, `note`. ערך: `true` / `false` / מחרוזת קצרה בעברית (מחרוזת שמתחילה ב"אין" או "לא" מוצגת כלא נגיש).
