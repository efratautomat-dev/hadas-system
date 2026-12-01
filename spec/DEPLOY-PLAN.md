# תוכנית פריסה: העדכון הגדול (ענף `fix/stage1-quick-wins`)

> נכתב 30.11.2026. נקודת חזרה בגיט: התגית `before-big-update` (= `origin/main` ‏5756d1d, מה שרץ היום בפרודקשן).
> רשימת הבדיקות המלאה: `spec/TESTS-BIG-UPDATE.md`.
>
> **עדכון 30.11:** הוחלט לדלג על השחזור לפרויקט הבדיקות (§0.6) ולפרוס לפרודקשן עם רשתות ביטחון.
> **הרצף לביצוע הוא סעיף 1.** סעיף 0 נשאר כרקע: מה אפשר לבדוק איפה, משתני הסביבה (§0.7) והשחזור לשימוש עתידי.
> הסקריפט `scripts/restore-backup.mjs` נשאר מוכן, כי הוא מקור השחזור אם משהו ישתבש.

---

## 0. מה יש לנו כסביבת בדיקות, ומה אפשר לבדוק עליה

### 0.1 מה זו סביבת הבדיקות

| | בדיקות (TEST / DEV) | פרודקשן |
|---|---|---|
| פרויקט Supabase | `vabfsbrrxfwgdzrbznln` ("hadas-dev") | `jcwphkuwwuxvjibmvgdh` ("hadas-system") |
| מי מחובר | ה-`.env` בשרת הזה, והפרונט המקומי (`npm run dev` בלי `?demo=1`) | Vercel, הטאבלטים, הדמו לא |
| נתונים | נתוני פיתוח ובדיקה. **לא עותק של הפרודקשן**, הרבה פחות שורות | הנתונים האמיתיים של הדס |
| סכֵמה | הוחלה בעבר ידנית ("out-of-band"), וטבלת היסטוריית המיגרציות **ריקה** (`spec/LAUNCH-PLAN.md` §3). לא ידוע בוודאות שהיא זהה לפרודקשן | כל המיגרציות עד 28.11 שנפרסו |
| פונקציות שרת (Edge Functions) | פרוסות, אבל **בלי הסודות** של Anthropic, Gmail ו-Drive. זה בכוונה, ולכן קליטה וצילום לא עובדים שם | פרוסות, עם כל הסודות |
| ג'ימייל | **אמור להיות לא מחובר** — לוודא בצעד 0.6.1 (בקובץ `.env` המקומי בשרת יש משתני `GMAIL_*`, אבל מה שקובע הוא הסודות של הפונקציות בפרויקט) | מחובר (תיבת הקליטה) |
| דרייב | **אמור להיות לא מחובר** — אותו דבר | מחובר |
| תזמונים (pg_cron) | לא ידוע. יש לבדוק בשאילתה למטה | קליטה כל 5 דק', גיבוי, התאמות (תשלומים כבוי מ-29.11) |
| מי פורס אליו | רק מהמחשב של בעלת העסק (ה-CLI של Supabase לא מחובר לשרת הזה) | אותו דבר |

✅ **מ-30.11 אין בקוד ערך של הדס** (סעיף 0.7): תיקיית הדרייב, כתובת תיבת התשלומים והשם עברו למשתני סביבה.
גם כך, **לא מחברים את סביבת הבדיקות לגוגל**: אסור להגדיר בה `GMAIL_*`, `DRIVE_ROOT_FOLDER_ID` או `PAYMENTS_INBOX_ADDRESS`.
בלי המשתנים האלה, כל פעולה בדרייב נכשלת בקול, וקליטת התשלומים לא עושה כלום.

### 0.2 לפני שבודקים: לוודא את מצב סביבת הבדיקות

מריצים ב-SQL Editor של **פרויקט הבדיקות**. כל השאילתות קריאה בלבד.

```sql
-- אילו מיגרציות רשומות (סביר שריק — ראו למעלה)
select version, name from supabase_migrations.schema_migrations order by version desc limit 20;

-- כמה שורות יש, כדי לדעת אם אפשר לבדוק "הצג עוד 100" ו-1000 שורות
select 'invoices' t, count(*) from public.invoices union all
select 'payments', count(*) from public.payments union all
select 'alerts', count(*) from public.alerts union all
select 'suppliers', count(*) from public.suppliers;

-- האם יש תזמונים בבדיקות
select jobname, schedule, active from cron.job order by jobname;
```

אותה שאילתת מיגרציות כדאי להריץ גם בפרודקשן ולהשוות. אם הסכֵמה בבדיקות לא תואמת, מריצים עליה קודם את כל
המיגרציות של הענף (`supabase db push --project-ref vabfsbrrxfwgdzrbznln`, מהמחשב של בעלת העסק).

### 0.3 מה מהרשימה (`TESTS-BIG-UPDATE.md`) אפשר לבדוק בבדיקות, ומה לא

**אפשר לבדוק בסביבת הבדיקות** (פרונט מקומי + המסד והפונקציות של הבדיקות):

| בדיקה | הערה |
|---|---|
| כל המיגרציות עוברות, כולל `FLAG-RETRO-DUPLICATES.sql` ואינדקס הכפילויות | זה גם מגלה פער סכֵמה מול הפרודקשן |
| "הצג עוד 100" | אחרי השחזור (0.6) יש בבדיקות את כל השורות האמיתיות |
| **המיגרציות שמשנות נתונים (25.11–28.11) על נתונים אמיתיים** | אחרי השחזור. זו הבדיקה החשובה ביותר: המיגרציות האלה לא הפיכות בפרודקשן |
| יתרות מהשרת מול היתרה בכרטיס, ל-3 ספקים | דורש פריסה של `hadas-api` החדש לבדיקות |
| "שתיהן תקינות" בכפילות, ומחיקה שנרשמת ב-`deletion_log` | מחיקת חשבונית שיש לה קובץ בדרייב תנסה לגשת לדרייב ותיכשל. זה צפוי בבדיקות, ומופיעה אזהרה |
| נתוני דוגמה לא מופיעים כשטבלה ריקה | בדיוק המקום הנכון לבדוק את זה |
| באנר "חלק מהנתונים לא נטענו" | אפשר לגרום לכשל בכוונה, למשל משתמש בלי הרשאה |
| הגדרות שננעלות כשהקריאה נכשלת | כנ"ל |
| העיצוב החדש, שמישות, טלפון/טאבלט, ביצועים במסכים | כולו בפרונט |
| התראות חדשות מופיעות במסך ובהגדרות | אפשר להכניס שורת התראה ידנית ולראות איך היא מוצגת |
| `job-health-watch` ו-`db-size-watch` (SQL) | אפשר להריץ את ה-SQL שבתוך המשימה ידנית ולראות שההתראה נוצרת |

**אי אפשר לבדוק בסביבת הבדיקות** (אין גוגל ואין Anthropic):
- קליטה מהמייל: קבלות תרומה, שולחים מוחרגים, תאריך חשוד, תעודה בלי תאריך, מייל שיווקי, סכום 0 / בלי ספק, מסמך בלי קובץ.
- צילום מהטאבלט, כולל "החשבונית כבר במערכת ✓".
- תוויות ג'ימייל, לולאת התשלומים, טיוטות.
- גיבוי לדרייב: יומי, קבצים מהאחסון, ניקוי לפי 30 + חודשי.
- `google_auth_failed`, ו-`job_failing` של הקליטה.

### 0.4 בדיקות שאפשר לעשות רק בפרודקשן: איך בבטחה

1. **חלון שקט.** לפרוס כשהעובדות לא עובדות (נמסר שהן לא עובדות במערכת יומיים). לא בזמן שמגיעים מיילים חשובים.
2. **גיבוי ממש לפני.** בהגדרות ← גיבוי ← "גיבוי עכשיו", ולוודא שהקבצים בדרייב. זה מקור השחזור, כי בתוכנית החינמית אין גיבוי של Supabase להורדה.
3. **להשאיר את הקליטה כבויה בזמן הפריסה:**
   ```sql
   select cron.alter_job((select jobid from cron.job where jobname = 'invoices-ingest-cron'), active := false);
   ```
4. **לפרוס בסדר של סעיף 1, ואז לבדוק במסמך שאת שולטת בו:**
   - לשלוח לתיבת הקליטה, עם התווית, חשבונית בדיקה אחת מכתובת שלך.
   - להפעיל קליטה ידנית ("סנכרן מיילים").
   - לבדוק ביומן הפעילות ובמסך שהחשבונית נקלטה נכון.
   - למחוק אותה, ולבדוק שהמחיקה נרשמה ב-`deletion_log`.
5. **אחרי ההצלחה,** להחזיר את התזמון: `active := true`.
6. **צילום:** צילום בדיקה אחד מהטאבלט של מסמך שכבר קיים במערכת, כדי לראות את "החשבונית כבר במערכת ✓".
7. **גיבוי:** להריץ "גיבוי עכשיו" נוסף, ולבדוק שנוצרה תיקיית "קבצים מהאחסון".

### 0.5 איך חוזרים אחורה

| מה | איך | הערה |
|---|---|---|
| **פרונט (Vercel)** | ב-Vercel ← Deployments ← הפריסה הקודמת ← "Promote to Production" | מיידי. הקוד הקודם נשמר גם בתגית `before-big-update` |
| **פונקציות שרת** | `git checkout before-big-update -- supabase/functions` ואז `supabase functions deploy <name> --project-ref jcwphkuwwuxvjibmvgdh` לכל אחת | מהמחשב של בעלת העסק |
| **תזמונים חדשים** | `select cron.unschedule('job-health-watch');` וכן `'system-logs-retention'`, `'db-size-watch'`, `'cron-history-retention'`. גיבוי בחזרה לשבועי: `cron.alter_job(..., schedule := '0 1 * * 1')` | בלי השפעה על נתונים |
| **מיגרציות של 29.11** (טבלאות ועמודות חדשות) | הפיכות. ראו SQL למטה | לא נוגעות בנתונים קיימים, חוץ מהסימון של `FLAG-RETRO-DUPLICATES` |
| **מיגרציות של 25.11–28.11** (החלטות הסטטוסים) | **לא הפיכות בבטחה.** חלקן **מעדכנות נתונים** (`payment_no_status`, `orders_no_partial_unarrive`, `return_three_states`, `statement_manual_check_only`) או **מוחקות עמודות** (`delivery_notes_no_approvals` מוחקת את `approved_at`) | אם צריך לחזור: שחזור הטבלאות המושפעות מגיבוי הדרייב של אותו בוקר. לכן הגיבוי בסעיף 0.4.2 חובה |

⚠️ **פרונט ישן מול מסד חדש לא עובד:** הפרונט שרץ היום עדיין קורא את `approved_at`, שהמיגרציה `20261128020000` מוחקת. לכן:
- את `delivery_notes_no_approvals` מריצים **רק אחרי** שהפרונט החדש באוויר.
- אם מחזירים את הפרונט אחורה אחרי שהיא רצה, מסכי התעודות ישברו עד שחזור העמודה.

SQL לביטול המיגרציות של 29.11 (רק אם באמת צריך):
```sql
drop index if exists public.invoices_supplier_number_unique;
alter table public.invoices drop column if exists duplicate_ok;
-- deletion_log: לא מוחקים — זה הרישום של מה שנמחק. אם חייבים: drop table public.deletion_log;
drop table if exists public.storage_backup_files;
alter table public.backup_runs drop column if exists pruned_at;
drop table if exists public.job_health;
-- ביטול הסימון לאחור של כפילויות (רק השורות שהסקריפט סימן):
-- update public.invoices set is_duplicate = false where id in (
--   select (payload->>'invoiceId') from public.alerts where payload->>'raisedBy' = 'retro-duplicates');
```

### 0.6 שחזור הגיבוי לפרויקט הבדיקות — צעד אחרי צעד (נדחה 30.11, לא בוצע לפני הפריסה הזו)

המטרה כפולה: לוודא שהשחזור עובד לפני שצריכים אותו באמת, ולקבל סביבת בדיקות עם הנתונים האמיתיים.
הכלי הוא `scripts/restore-backup.mjs`. ברירת המחדל שלו היא בדיקה בלבד, בלי כתיבה. נבדק מול Postgres מקומי
(1,203 ספקים, הפניה עצמית בהזמנות, טבלה תפוסה, סכֵמה חסרה, גיבוי בלי מניפסט — כל השמירות עצרו כמצופה).

**מריצים על המחשב שממנו את פורסת (`supabase`), בתיקיית הריפו, אחרי `git pull` של הענף `fix/stage1-quick-wins`.**
צריך Node 18 ומעלה.

**0.6.1 — לוודא שהבדיקות לא מחוברות לגוגל ושלא ירוץ שם כלום** (לפני שיש בה נתונים אמיתיים)
```bash
supabase secrets list --project-ref vabfsbrrxfwgdzrbznln
```
מוצגים רק שמות. אם מופיע אחד מאלה — `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`,
`DRIVE_ROOT_FOLDER_ID`, `PAYMENTS_INBOX_ADDRESS` — להסיר:
```bash
supabase secrets unset GMAIL_REFRESH_TOKEN GMAIL_CLIENT_ID GMAIL_CLIENT_SECRET --project-ref vabfsbrrxfwgdzrbznln
```
ובעורך ה-SQL של **הבדיקות** — לכבות כל תזמון:
```sql
select jobname, active from cron.job;                         -- לראות
select cron.alter_job(jobid, active := false) from cron.job;  -- לכבות הכל (בבדיקות בלבד!)
```

**0.6.2 — להוריד את הגיבוי**
1. בדרייב: `גיבויים` ← התיקייה של היום (`2026-11-30`...).
2. לוודא שיש בה `_manifest.json`. בלעדיו הגיבוי לא הושלם, והסקריפט יסרב.
3. קליק ימני ← "הורדה" (דרייב יוריד zip). לחלץ לתיקייה, למשל `~/restore/2026-11-30`.

**0.6.3 — מפתח השירות של הבדיקות**
בלוח הבקרה של Supabase, בפרויקט **hadas-dev**: Project Settings ← API ← `service_role` ← להעתיק.
לא שומרים אותו בקובץ. מכניסים אותו רק לפקודה בצעד הבא.

**0.6.4 — בדיקה בלבד (לא כותבת כלום)**
```bash
TARGET_SUPABASE_URL=https://vabfsbrrxfwgdzrbznln.supabase.co \
TARGET_SERVICE_ROLE_KEY='<המפתח מצעד 0.6.3>' \
RESTORE_FORBIDDEN_REFS=jcwphkuwwuxvjibmvgdh \
node scripts/restore-backup.mjs ~/restore/2026-11-30
```
`RESTORE_FORBIDDEN_REFS` הוא הבלם: אם בטעות הודבק המפתח של הפרודקשן, הסקריפט מסרב.

התשובה מראה לכל טבלה כמה שורות בגיבוי וכמה יש עכשיו בבדיקות. שלוש תשובות אפשריות:
- **"בדיקה בלבד — לא נכתב כלום"** → ממשיכים ל-0.6.5.
- **"columns in the backup but not in the target"** → הסכֵמה של הבדיקות מאחורי הפרודקשן. לשלוח לי את הפלט,
  ואתן את ה-SQL המדויק להשלמה.
- **אותה הודעה על עמודה שמיגרציה חדשה מחקה** (למשל `approved_at`, אם הענף כבר הוחל על הבדיקות) →
  להוסיף `--skip-missing-columns`. כל עמודה כזו מוצגת בשמה.

**0.6.5 — השחזור עצמו**
אם הבדיקות כבר קיבלו את המיגרציה `20261129000000_invoice_number_unique`, להוריד קודם את האינדקס. אחרת, חשבוניות
כפולות מהפרודקשן ייכשלו בהכנסה:
```sql
drop index if exists public.invoices_supplier_number_unique;   -- בבדיקות בלבד
```
ואז אותה פקודה מ-0.6.4, עם התוספת:
```bash
  … node scripts/restore-backup.mjs ~/restore/2026-11-30 --apply --confirm=vabfsbrrxfwgdzrbznln --wipe
```
- `--confirm` חייב להיות שם הפרויקט שנדרס. הקלדה של שם אחר עוצרת.
- `--wipe` מוחק את מה שיש עכשיו בבדיקות בטבלאות שבגיבוי, ומכניס את הגיבוי במקומו.
- בסוף הסקריפט סופר שוב כל טבלה ומשווה לגיבוי. "השחזור הושלם" מופיע רק אם הכל זהה.
- אם נעצר באמצע: מתקנים את הסיבה ומריצים שוב את אותה פקודה. `--wipe` מתחיל מנקי.

**0.6.6 — לוודא**
אותן שלוש שאילתות, פעם בבדיקות ופעם בפרודקשן. המספרים צריכים להיות זהים, חוץ משורות שנוספו בפרודקשן
אחרי שעת הגיבוי:
```sql
select 'invoices' t, count(*) from public.invoices union all
select 'payments', count(*) from public.payments union all
select 'suppliers', count(*) from public.suppliers;
```
ובפרונט המקומי מול הבדיקות (`npm run dev` בשרת, בלי `?demo=1`): לפתוח 3 ספקים ולהשוות יתרה לפרודקשן.

**0.6.7 — עכשיו לבדוק את העדכון על הנתונים האמיתיים**
1. `FLAG-RETRO-DUPLICATES.sql` שלב 1, ואז שלב 2.
2. כל מיגרציות הענף (`supabase db push --project-ref vabfsbrrxfwgdzrbznln`).
3. פריסת הפונקציות של הענף לבדיקות — **בלי** סודות גוגל.
4. הרשימה ב-`TESTS-BIG-UPDATE.md`, בחלקים שבסעיף 0.3.

**מה השחזור לא מחזיר** (כתוב גם במניפסט):
- **התחברויות.** `auth.users` של הבדיקות נשארות כמו שהן. `allowed_users` מגיע מהפרודקשן, אז נכנסים לבדיקות
  עם מייל שמופיע ברשימה של הפרודקשן.
- **קבצים.** האחסון של הבדיקות ריק, אז "פתח קובץ" על תמונה מהטאבלט ייכשל, עם הודעה. קישורי דרייב מובילים
  לדרייב של הפרודקשן, לקריאה בלבד, ורק למי שיש לו גישה.

⚠️ **מעכשיו יש בבדיקות נתונים אמיתיים של הדס.** הפרויקט פרטי, וכך הוא נשאר. כשמסיימים, אפשר למחוק אותם
בשחזור של גיבוי ריק, או מלוח הבקרה.

### 0.7 ערכים של לקוחה: מה יצא מהקוד, ואיפה הוא נקבע עכשיו

| הערך | איפה היה | איפה נקבע מעכשיו | בפרודקשן צריך |
|---|---|---|---|
| תיקיית השורש בדרייב | `_shared/drive-filing.ts` | סוד פונקציות `DRIVE_ROOT_FOLDER_ID` | **להגדיר לפני פריסת הפונקציות.** הערך: ה-ID שהיה בקוד (ב-`before-big-update`) |
| תיבת התשלומים | `payments-ingest` | סוד `PAYMENTS_INBOX_ADDRESS` | להגדיר אם מחזירים את קליטת התשלומים. בלעדיו הקליטה לא עושה כלום |
| מפתח `drive-reconcile` | קבוע בקוד | סוד `DRIVE_RECONCILE_KEY` | רק אם משתמשים בכלי. בלעדיו הכלי סגור |
| שם המערכת, ברכה, כותרת לשונית, לוגו | `src/brand.config.ts` | `VITE_BRAND_NAME` / `_GREETING` / `_TAB_TITLE` / `_LOGO` ב-Vercel | **להגדיר ב-Vercel לפני המיזוג.** בלי זה הפרודקשן יציג "InControl" בלי שם בברכה |
| מייל המנהלת במסך ההמתנה | `WaitingScreen.tsx` | `VITE_BRAND_SUPPORT_EMAIL` ב-Vercel | להגדיר. בלי זה מוצג "לשאלות פנו למנהלת" בלי כתובת |
| "חנות הדס" בנושא מייל הכרטסת, "מערכת הדס" ב-PDF | `StatementReconciliation`, `returnPdf`, `statementPdf` | `brand.appName` (מ-`VITE_BRAND_NAME`) | אותו משתנה |
| "הדס כהן" כברירת מחדל בדוח החודשי | `Settings.tsx` | ריק; נשמר בהגדרות | כלום. מה שכבר שמור בהגדרות נשאר |
| צבע הפעולה | `brand.config.ts` | אופציונלי: `VITE_BRAND_PRIMARY` / `_PRIMARY_DARK` / `_ACTIVE_BG` | כלום (ברירת המחדל היא העיצוב שאושר) |
| `drive-probe`, `drive-migrate` | פונקציות חד-פעמיות עם מזהי תיקיות ומפתח בקוד | **נמחקו מהריפו** | אם הן פרוסות בפרודקשן: `supabase functions delete drive-probe` ו-`drive-migrate` |

**נשאר בריפו בכוונה, להחלטתך:**
- `public/logo.png` — הלוגו של הדס, כקובץ. `VITE_BRAND_LOGO=/logo.png` ממשיך לעבוד. ללקוחה אחרת מעלים לוגו
  בהגדרות, או מחליפים את הקובץ בעותק שלה.
- `public/app/stores.json` — רשימת החנויות של אפליקציית הטאבלט. זו רשימה של **כל** הלקוחות, ולכן השורה של
  הדס שם היא נתון ולא קוד.
- `spec/` ו-`docs/` — מתעדים את המערכת של הדס, ומוזכר בהם מזהה הפרויקט שלה. זה תיעוד ולא קוד שרץ.
- `GMAIL_USER_EMAIL` היה תמיד משתנה סביבה.

---

## 1. רצף הפריסה לפרודקשן — צעד אחרי צעד

**הקבצים:**
- `supabase/DEPLOY-SAFETY-NET.sql` מכיל רק שאילתות SELECT: §0 בדיקה מקדימה, §1 ייצוא, §2 צילום מצב.
- כל תוצאה נשמרת כ-CSV בתיקייה אחת במחשב שלך, למשל `deploy-2026-12/`. בעורך ה-SQL: Results ← Download ← CSV.

**לפני היום עצמו:**
- **חלון שקט:** לא ביום ראשון בבוקר, כי `matching-run` רצה בראשון ב-06:00. לא בזמן שהעובדות עובדות.
- **⚠️ מסך הבית:** הפרודקשן מציג היום את ה-`Dashboard` הישן. הענף (על בסיס `demo/next`) מחליף אותו במסך הבית החדש עם "המשימות שלי", שעד עכשיו היה רק בדמו. לוודא עם הדס שזה מה שהיא רוצה. אם לא, צריך להחזיר את ה-Dashboard לפני המיזוג.
- **הקוד במחשב שלך:** במחשב שממנו את פורסת, `git fetch && git checkout fix/stage1-quick-wins && git pull`.

### שלב א — הכנה (שום דבר עוד לא משתנה)

**1. משתני סביבה (§0.7):**
- **ב-Vercel** (Settings ← Environment Variables ← Production): `VITE_BRAND_NAME=הדס`, `VITE_BRAND_GREETING=הדס`,
  `VITE_BRAND_TAB_TITLE=מערכת הדס`, `VITE_BRAND_LOGO=/logo.png`, `VITE_BRAND_SUPPORT_EMAIL=<המייל של הדס>`.
  הם נכנסים לתוקף רק בבנייה הבאה, כך שהגדרה עכשיו לא משנה את מה שרץ.
- **בסודות הפונקציות בפרודקשן** (Edge Functions ← Secrets):
  - `DRIVE_ROOT_FOLDER_ID` = המזהה שהיה בקוד עד עכשיו. אפשר לראות אותו כך:
    `git show before-big-update:supabase/functions/_shared/drive-filing.ts | grep DRIVE_ROOT_ID`.
  - `PAYMENTS_INBOX_ADDRESS` לא מגדירים. קליטת התשלומים כבויה, ובלי המשתנה היא גם לא עושה כלום.

**2. כיבוי הקליטה למשך הפריסה:**
```sql
select cron.alter_job((select jobid from cron.job where jobname = 'invoices-ingest-cron'), active := false);
select jobname, active from cron.job order by jobname;   -- לוודא
```

**3. גיבוי טרי:**
- בהגדרות ← גיבוי ← "גיבוי עכשיו".
- בדרייב: `גיבויים` ← התיקייה של היום ← לוודא שיש `_manifest.json`.
- להוריד את התיקייה (zip) גם למחשב, לתיקיית הפריסה. זה מקור השחזור המלא.

**4. בדיקה מקדימה** (`DEPLOY-SAFETY-NET.sql` §0): שתי שאילתות, 0.1 ו-0.2. לשלוח לי את התוצאה.
- ב-0.1 כל שורות "already_there" צריכות להיות `false`, וכל שורות "NEEDED" צריכות להיות `true`.
- 0.2 מראה כמה שורות כל צעד בלתי הפיך ישנה.
- אם משהו לא כמצופה, עוצרים כאן ומדברים.

**5. ייצוא** (§1): שמונה שאילתות, 1.1 עד 1.8. כל אחת נשמרת כ-CSV בשם שכתוב בהערה שלה.
- כל שורה בתוצאה היא פקודת UPDATE שמחזירה את הערך של היום.
- תוצאה ריקה אומרת שאין מה לשנות. גם אותה שומרים.

**6. צילום מצב "לפני"** (§2):
- להריץ 2.1, 2.2 ו-2.3.
- לשמור בשמות `snapshot-before-balances.csv`, `snapshot-before-fingerprint.csv` ו-`snapshot-before-counts.csv`.

### שלב ב — מסד הנתונים

**7. כפילויות לאחור** (`FLAG-RETRO-DUPLICATES.sql`):
- להריץ שלב 1 ולעבור על הזוגות.
- לשמור את התוצאה כ-`flag-retro-pairs.csv`. היא מסבירה מראש את השינוי ביתרות בצעד 13.
- להריץ שלב 2.

**8. מיגרציות, אחת-אחת בעורך ה-SQL ובסדר הזה:**
- **לדלג על `20261128020000`.** היא רצה בצעד 11.
- אם אחת נכשלת, עוצרים ושולחים לי את השגיאה. כל הקבצים כתובים כך שאפשר להריץ אותם שוב.

```
20261106000000_employee_line_items_mask.sql
20261125000000_record_notes.sql
20261125010000_payment_matching.sql
20261125020000_statement_checks.sql
20261125030000_delivery_link_approval.sql
20261125040000_return_credit_link.sql
20261125050000_orders_carried_by.sql
20261125060000_employee_reads_notes.sql
20261128000000_payment_no_status.sql
20261128010000_orders_no_partial_unarrive.sql
20261128030000_statement_manual_check_only.sql
20261128100700_return_three_states.sql
20261129000000_invoice_number_unique.sql
20261129010000_deletion_log.sql
20261129020000_storage_backup_files.sql
20261129030000_backup_runs_pruned.sql
20261129040000_job_health.sql
```

### שלב ג — קוד

**9. פונקציות** (מהמחשב שלך):
```bash
supabase functions deploy invoices-ingest  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy payments-ingest  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy hadas-api        --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy backup-run       --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy drive-reconcile  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions list --project-ref jcwphkuwwuxvjibmvgdh   # אם מופיעות drive-probe / drive-migrate:
supabase functions delete drive-probe  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions delete drive-migrate --project-ref jcwphkuwwuxvjibmvgdh
```

**10. פרונט:**
- **Vercel:** לפתוח PR מ-`fix/stage1-quick-wins` ל-`main` ולמזג. לוודא שהבאנדל החי באמת התחלף, ושמופיע השם "הדס". אם Vercel לא הפעיל בנייה, להפעיל ידנית "Create Deployment" (ראו `docs/08`).
- **דמו:** `npm run deploy:demo` מהשרת. אני מריץ, באישורך.

**11. רק עכשיו** `20261128020000_delivery_notes_no_approvals.sql`:
- הפרונט הישן קרא את `approved_at`, והפרונט החדש כבר באוויר.
- לפני ההרצה לרענן את המערכת בדפדפן ולוודא שמסך תעודות המשלוח עובד.

### שלב ד — לוודא

**12. צילום מצב "אחרי":** שוב 2.1, 2.2 ו-2.3, בשמות `snapshot-after-*.csv`.

**13. השוואה** (אפשר לשלוח לי את שני הצילומים, ואשווה):

| מה | מה צפוי |
|---|---|
| `fingerprint` ויתרות | **זהים**, חוץ מספקים שהיו להם זוגות בצעד 7. אצלם היתרה יורדת בדיוק בסכום החשבונית המאוחרת בכל זוג. אם יש הפרש אחר, עוצרים |
| `invoices` | אותן שורות ואותם סכומים. רק החשבוניות שסומנו בצעד 7 עוברות לדלי "· כפולה" |
| `payments` | כל הסטטוסים חוץ מ-`cancelled` עוברים ל-`paid`. מספר השורות והסכום הכולל זהים |
| `delivery_notes` | `awaiting_approval` עובר ל-`in_ledger / archived`. אותו מספר שורות |
| `orders` | `order_partial` עובר ל-`order_arrived`. אותו מספר שורות |
| `returns` | הסטטוסים עוברים לשלושה: `זוכתה` / `נדחתה` / `ממתינה לזיכוי`. אותו מספר שורות |
| `vendor_statements` | `matched` / `mismatch` עוברים ל-`needs_review` |
| `alerts (open)` | `statement_mismatch` יורד לאפס. נוספות התראות `invoice_duplicate`, אחת לכל זוג מצעד 7 |

**14. תחזוקה:**
- **ניקוי היומן הישן:** להריץ את זה שוב ושוב עד שיוצא `DELETE 0`, ואז פעם אחת `VACUUM FULL`:
  ```sql
  delete from public.system_logs where id in (
    select id from public.system_logs where "timestamp" < now() - interval '30 days' limit 50000);
  ```
  ואז, **בהרצה נפרדת ולבד** (VACUUM לא רץ יחד עם פקודות אחרות, והוא נועל את הטבלה לדקה-שתיים):
  ```sql
  vacuum full public.system_logs;
  ```
- **תזמונים חדשים:** להריץ את `SCHEDULE-LOG-RETENTION.sql`. הוא יוצר ארבעה תזמונים.
- **גיבוי יומי:**
  ```sql
  select cron.alter_job((select jobid from cron.job where jobname = 'backup-weekly-cron'), schedule := '0 1 * * *');
  ```

**15. חשבונית לבדיקה** (הקליטה האוטומטית עדיין כבויה):
1. מכתובת מייל שלך, לשלוח חשבונית PDF אחת לתיבת הקליטה עם התווית "מסמכים מספקים".
2. במערכת, ללחוץ "סנכרן מיילים".
3. לבדוק:
   - היא מופיעה בחשבוניות עם הספק, הסכום והתאריך הנכונים.
   - הקובץ נפתח.
   - היא נשמרה בדרייב בתיקייה הנכונה. זה מאמת את `DRIVE_ROOT_FOLDER_ID`.
4. למחוק אותה ולבדוק שנוספה שורה ב-`deletion_log`:
   ```sql
   select * from public.deletion_log order by deleted_at desc limit 3;
   ```
5. בטאבלט: לצלם מסמך שכבר נמצא במערכת, ולראות שמופיע "החשבונית כבר במערכת ✓".
6. "גיבוי עכשיו" נוסף, ולוודא שנוצרה תיקיית "קבצים מהאחסון".

**16. הדלקה:**
```sql
select cron.alter_job((select jobid from cron.job where jobname = 'invoices-ingest-cron'), active := true);
```
אחרי 10 דקות, ביומן הפעילות צריכה להופיע ריצה אוטומטית, ולא צריכה להופיע התראת "משימה אוטומטית נכשלת".

---

## 2. אם משהו משתבש — לפי מה ומתי

| קרה ב... | מה עושים |
|---|---|
| צעדים 1–6 | שום דבר לא השתנה. מפסיקים, ומדליקים את הקליטה (צעד 16) |
| צעד 7 | `update public.invoices set is_duplicate = false where id in (select payload->>'invoiceId' from public.alerts where payload->>'raisedBy' = 'retro-duplicates');`, ואז מוחקים את ההתראות האלה. או מריצים את `export-8` |
| צעד 8 (מיגרציה נכשלה) | עוצרים ושולחים לי את השגיאה. המיגרציות שכבר רצו רק מוסיפות, חוץ מאלה של 28.11. לגבי אלה, ראו בשורה הבאה |
| צריך להחזיר ערכים שנדרסו | להדביק את קובצי ה-`export-*.csv` בעורך ה-SQL (עמודה אחת, פקודות UPDATE). לפני `export-2` להריץ `alter table public.orders drop constraint orders_status_check;`, ולפני `export-3` להריץ `alter table public.delivery_notes drop constraint delivery_notes_stage_check;` |
| צעדים 9–10 (קוד) | **פרונט:** ב-Vercel ← Deployments ← הפריסה הקודמת ← Promote. **פונקציות:** `git checkout before-big-update -- supabase/functions` ואז deploy לכל אחת. ⚠️ פונקציות ישנות צריכות את `DRIVE_ROOT_ID` הישן, שהיה קבוע בקוד שלהן, ולכן הן עובדות גם בלי המשתנה |
| אחרי צעד 11 | הפרונט הישן קורא את `approved_at`, שכבר נמחקה. אם חוזרים לפרונט הישן, קודם `alter table public.delivery_note_invoices add column approved_at timestamptz, add column approved_by text; update public.delivery_note_invoices set approved_at = coalesce(created_at, now());` |
| השוואה בצעד 13 לא תואמת | לא מדליקים את הקליטה. שולחים לי את שני הצילומים |
| הכול אבוד | `scripts/restore-backup.mjs` עם תיקיית הגיבוי מצעד 3 (§0.6, עם `--confirm=jcwphkuwwuxvjibmvgdh` ובלי `RESTORE_FORBIDDEN_REFS`). רק אחרי שמדברים |
