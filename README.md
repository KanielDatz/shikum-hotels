# מפת מלונות הבראה — Shikum Hotels Community Map

> **מיזם קהילתי עצמאי:** אתר זה פותח על ידי הקהילה ולמען הקהילה בקוד פתוח, ו**אינו קשור, אינו מופעל ואינו ממומן על ידי משרד הביטחון או אגף השיקום**. המידע מבוסס על נתונים פומביים וחוות דעת גולשים, ואינו מחליף בדיקה רשמית מול אגף השיקום או חברות התיירות.

אתר מפה וביקורות אינטראקטיבי בעברית (RTL) המרכז את כל **103 המלונות** שבהם ניתן לממש זכאות לימי הבראה של אגף השיקום.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/import?s=https://github.com/KanielDatz/shikum-hotels)

## תכונות עיקריות
- **מפה אינטראקטיבית של ישראל** (`Leaflet` + `MarkerCluster`) עם קידוד צבע לפי סוג אירוח (הכל כלול / פנסיון מלא / חצי פנסיון / לינה וארוחת בוקר).
- **סינון מתקדם:** חיפוש חופשי, אזור, בסיס אירוח, כשרות גלאט, חברת תיירות (`אשת טורס` / `השטיח המעופף`), סוג זכאות (הבראה, חמי מרפא במלון/מחוץ למלון, אסתמה, פסוריאזיס) ומסנן "חדש להזמנות".
- **כרטיס מלון וביקורות קהילה:** תיאור, יתרונות וחסרונות, דירוג כוכבים, והעלאת תמונות דחוסות (נשמר כרגע ב-`localStorage` במצב MVP, עם חוקי Firebase מוכנים לחיבור לפרודקשן).

## מבנה הפרויקט
- [`index.html`](./index.html) — אפליקציית MVP מלאה ועצמאית (מוכנה לפריסה מיידית ב-Vercel).
- [`data/hotels.json`](./data/hotels.json) — מאגר 103 המלונות המנורמל כולל קואורדינטות.
- [`data/shikum_current_list.md`](./data/shikum_current_list.md) — טבלת המקור המלאה.
- [`vercel.json`](./vercel.json) — הגדרות פריסה ו-Security Headers ל-Vercel.
- [`firebase/`](./firebase/) — תבנית קונפיגורציה (`firebase-config.example.js`) וחוקי אבטחה ל-Firestore ו-Storage.
- [`ANTIGRAVITY_BRIEF.md`](./ANTIGRAVITY_BRIEF.md) — תדריך הפיתוח ומפת הדרכים לשלב הבא (Firebase Auth + Gatekeeper קהילתי ללא איסוף PHI/תעודות).

## הרצה מקומית
```bash
python3 -m http.server 8080
```
לאחר מכן פתחו `http://localhost:8080`.

## פריסה ל-Vercel
הריפו מוכן לפריסה סטטית ללא צעד Build:
1. היכנסו ל-[Vercel Import](https://vercel.com/new/import?s=https://github.com/KanielDatz/shikum-hotels) (או `vercel.com/new` → Import `KanielDatz/shikum-hotels`).
2. השאירו את Framework Preset על **Other** (ללא Build Command, Output Directory ריק / שורש).
3. לחצו **Deploy** — כל `git push` לענף `main` יתפרס אוטומטית.

## עקרונות פרטיות
בחיבור עתידי של אימות זכאים (Gatekeeper), **חל איסור מוחלט** לבקש העלאת תעודת נכה, ת"ז או מסמכים רפואיים. האימות יבוצע באמצעות קוד הזמנה קהילתי ושאלת סינון קהילתית בלבד דרך Vercel Serverless Function (`/api/verify-member`).
