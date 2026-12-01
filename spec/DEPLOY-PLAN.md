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
   - להפעיל קליטה ידנית: פקודת התזמון פעם אחת ב-SQL (צעד 18 ב-§1).
   - לבדוק ביומן הפעילות ובמסך שהחשבונית נקלטה נכון.
   - למחוק אותה, ולבדוק שהמחיקה נרשמה ב-`deletion_log`.
5. **אחרי ההצלחה,** להחזיר את התזמון: `active := true`.
6. **צילום:** צילום בדיקה אחד מהטאבלט של מסמך שכבר קיים במערכת, כדי לראות את "החשבונית כבר במערכת ✓".
7. **גיבוי:** להריץ "גיבוי עכשיו" נוסף, ולבדוק שנוצרה תיקיית "קבצים מהאחסון".

### 0.5 איך חוזרים אחורה

> **הגרסה המעודכנת והמלאה נמצאת ב-§2** (01.12, אחרי הסקירה). הטבלה כאן נשארת כרקע.

| מה | איך | הערה |
|---|---|---|
| **פרונט (Vercel)** | ב-Vercel ← Deployments ← הפריסה הקודמת ← "Promote to Production" | מיידי. הקוד הקודם נשמר גם בתגית `before-big-update` |
| **פונקציות שרת** | `git checkout before-big-update -- supabase/functions` ואז `supabase functions deploy <name> --project-ref jcwphkuwwuxvjibmvgdh` לכל אחת | מהמחשב של בעלת העסק |
| **תזמונים חדשים** | `select cron.unschedule('job-health-watch');` וכן `'system-logs-retention'`, `'db-size-watch'`, `'cron-history-retention'`. גיבוי בחזרה לשבועי: `cron.alter_job(..., schedule := '0 1 * * 1')` | בלי השפעה על נתונים |
| **מיגרציות של 29.11** (טבלאות ועמודות חדשות) | הפיכות. ראו SQL למטה | לא נוגעות בנתונים קיימים, חוץ מהסימון של `FLAG-RETRO-DUPLICATES` |
| **מיגרציות של 25.11–28.11** (החלטות הסטטוסים) | **לא הפיכות בבטחה.** חלקן **מעדכנות נתונים** (`payment_no_status`, `orders_no_partial_unarrive`, `return_three_states`, `statement_manual_check_only`) או **מוחקות עמודות** (`delivery_notes_no_approvals` מוחקת את `approved_at`) | אם צריך לחזור: שחזור הטבלאות המושפעות מגיבוי הדרייב של אותו בוקר. לכן הגיבוי בסעיף 0.4.2 חובה |

⚠️ **קוד ישן מול מסד חדש לא עובד** (תוקן 01.12, ממצא 8 בסקירה). הסיבה היא לא `approved_at`, שהקוד הישן בכלל לא קורא. הסיבה היא ה-CHECK החדשים, ומצב ההחזרות שהקליטה הישנה מפרשת לא נכון. הסדר הנכון נמצא ב-§1, והחזרה המלאה ב-§2.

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
| `drive-reconcile` | פונקציה עם מפתח קבוע בקוד | **נמחקה מהריפו** (החלטה 01.12) | `supabase functions delete drive-reconcile` (§1 צעד 9) |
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

### איך אנחנו פורסים (מה שקיים בריפו, 01.12)
- **אין CI.** אין `.github` ואין GitHub Actions. אין גם `vercel.json`.
- **Vercel:** פורס את הפרונט לבד כשמשהו נכנס ל-`main` (חיבור Git של Vercel).
- **הדמו:** נבנה ומסונכרן ידנית מהשרת הזה, ב-`npm run deploy:demo`.
- **צד השרת לא עובר דרך npm ולא דרך Vercel.**
  - **מיגרציות:** את מריצה אותן בעורך ה-SQL של סופבייס.
  - **פונקציות:** `supabase functions deploy`, מהמחשב שלך.
  - השרת הזה לא מחובר לפרודקשן.

לכן הרצף כאן ידני, ומסודר לפי מה שכל צעד צריך שכבר יהיה באוויר.

**הקבצים:**
- `supabase/DEPLOY-SAFETY-NET.sql`: רק SELECT. §0 בדיקה מקדימה, §1 ייצוא, §2 צילום מצב.
- `supabase/FLAG-RETRO-DUPLICATES.sql`: קריאה בלבד.
- `supabase/FLAG-RETRO-DUPLICATES-STEP2.sql`: פועל.
- כל תוצאה נשמרת כ-CSV בתיקייה אחת, למשל `deploy-2026-12/`. בעורך: Results ← Download ← CSV.

**לפני היום עצמו:**
- **חלון שקט:**
  - לא ביום ראשון בבוקר, כי `matching-run` רץ ב-06:00.
  - **העובדות לא עובדות במערכת מצעד 8 עד צעד 12.** זה בין מסד חדש לקוד ישן (ממצא 3 בסקירה).
- **מסך הבית:** בפרודקשן נשאר ה-Dashboard הישן. מסך הבית החדש עם "המשימות שלי" רק בדמו (החלטה מ-30.11, בקוד מ-`1395f18`).
- **במחשב שלך:** `git fetch && git checkout fix/stage1-quick-wins && git pull`.

### שלב א — הכנה (שום דבר עוד לא משתנה)

**1. משתני סביבה (§0.7), לפני כל דבר אחר.** בלעדיהם המערכת נקראת "InControl", והדרייב והגיבוי נכשלים (ממצא 15).
- **ב-Vercel:** vercel.com ← הפרויקט ← Settings ← Environment Variables. לכל משתנה: Key, Value, ובסביבות מסמנים רק Production. ואז Save.
  - `VITE_BRAND_NAME`
  - `VITE_BRAND_GREETING`
  - `VITE_BRAND_TAB_TITLE`
  - `VITE_BRAND_LOGO`. הערך: `/logo.png`.
  - `VITE_BRAND_SUPPORT_EMAIL`
- **בסופבייס:** supabase.com ← **hadas-system** (`jcwphkuwwuxvjibmvgdh`, לא hadas-dev) ← Edge Functions ← Secrets ← Add new secret.
  - `DRIVE_ROOT_FOLDER_ID`: המזהה של תיקיית השורש בדרייב (החלק בכתובת אחרי `folders/`), או מה שמחזירה הפקודה `git show before-big-update:supabase/functions/_shared/drive-filing.ts | grep DRIVE_ROOT_ID`.
  - `PAYMENTS_INBOX_ADDRESS` **לא** מגדירים. קליטת התשלומים כבויה. אם היא תודלק בלי המשתנה, תופיע "משימה אוטומטית נכשלת".

**2. כיבוי הקליטה:**
```sql
select cron.alter_job((select jobid from cron.job where jobname = 'invoices-ingest-cron'), active := false);
select jobname, schedule, active from cron.job order by jobname;   -- לוודא, ולשמור את התוצאה
```

**3. גיבוי טרי:**
- הגדרות ← גיבוי ← "גיבוי עכשיו".
- בדרייב: `גיבויים` ← התיקייה של היום ← לוודא שיש `_manifest.json`.
- להוריד את התיקייה (zip) למחשב.

**4. בדיקה מקדימה** (`DEPLOY-SAFETY-NET.sql` §0): 0.1, 0.2 ו-0.3. **לשלוח לי לפני שממשיכים.**
- **0.1 (ממצא 11):**
  - השורות `delivery_note_invoices.approved_at`, `returns.credit_invoice_id`, `orders.carried_by`, `invoices.duplicate_ok`, ארבע הטבלאות (`record_notes`, `invoice_payments`, `deletion_log`, `job_health`) ו-`returns_v` — **תשע**, צריכות להיות `false`.
  - כל שורות ה-`NEEDED` צריכות להיות `true`, כולל `backup_runs`, `ledger_marks` ו-`suppliers_v.partial_return`, שלוש מיגרציות שהתוכנית מניחה שכבר רצו.
  - אם אחת מהן לא כמצופה, עוצרים.
- **0.2 (ממצא 7):**
  - כמה שורות כל צעד משנה.
  - תשלומים לפי סטטוס.
  - זוגות כפולים לפי "סכום זהה" ו"סכום שונה".
  - **כמה החזרות סגורות ייפתחו מחדש.**
- **0.3:** רשימת ההחזרות שייפתחו מחדש. לעבור עליה. החזרה שבאמת זוכתה ואין עליה שום פרט זיכוי צריכה ההחלטה שלך: להשאיר אותה כך, או להוסיף לה את מספר הזיכוי לפני המיגרציה.

**5. ייצוא** (§1): 1.1 עד 1.8, כל אחד ל-CSV בשם שכתוב בהערה. אלה קובצי החזרה אחורה, ושומרים גם תוצאה ריקה.

**6. צילום מצב "לפני"** (§2): 2.1, 2.2 ו-2.3, לקבצים `snapshot-before-*.csv`.

### שלב ב — מסד הנתונים (רק מה שהקוד הישן עדיין עובד איתו)

**7. כפילויות לאחור:**
- `FLAG-RETRO-DUPLICATES.sql` לקריאה. לשמור את התוצאה כ-`flag-retro-pairs.csv`.
- `FLAG-RETRO-DUPLICATES-STEP2.sql`:
  - **סכום זהה:** המאוחרת מסומנת ככפולה ויוצאת מהיתרה.
  - **סכום שונה:** התראה בלבד, ושתיהן נשארות ביתרה.

**8. מיגרציות, קבוצה ראשונה, אחת-אחת בעורך ובסדר הזה.** אם אחת נכשלת, עוצרים ושולחים לי את השגיאה. כל אחת רצה בטרנזקציה אחת, אז כישלון לא משאיר שום דבר באמצע. כל המיגרציות החדשות הורצו לפי הסדר על Postgres מקומי לפני הפריסה.
```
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
20261201000000_merge_suppliers_complete.sql
20261201005000_mask_prices_function.sql
20261201010000_employee_returns_mask.sql
20261201030000_revoke_backup_inventory.sql
20261201040000_grants_and_system_logs.sql
20261201070000_ingest_failures_first_failed.sql
```
**לא בקבוצה הזו:**
- `20261106000000` ו-`20261201020000` (מסכת המחירים ב-views): רצות בצעד 10, צמוד ל-hadas-api החדש (ממצא 3).
- `20261128020000` (CHECK על שלב התעודה): רצה בצעד 10. ה-hadas-api הישן עדיין כותב `awaiting_approval`.
- `20261201060000` (סגירת הקריאה מטבלת `returns`): רצה בצעד 12, אחרי הפרונט. ה-view `returns_v` עצמו נוצר כבר כאן, כך שהפרונט החדש לעולם לא פוגש view חסר.

### שלב ג — קוד

**9. פונקציות** (מהמחשב שלך):
```bash
supabase functions deploy hadas-api        --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy invoices-ingest  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy payments-ingest  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy backup-run       --project-ref jcwphkuwwuxvjibmvgdh
supabase functions list --project-ref jcwphkuwwuxvjibmvgdh
supabase functions delete drive-reconcile --project-ref jcwphkuwwuxvjibmvgdh   # אם מופיעה ברשימה
supabase functions delete drive-probe     --project-ref jcwphkuwwuxvjibmvgdh   # אם מופיעה ברשימה
supabase functions delete drive-migrate   --project-ref jcwphkuwwuxvjibmvgdh   # אם מופיעה ברשימה
```
`hadas-api` נפרסת **ראשונה**, כי צעד 10 תלוי בה.

**9א. לוודא שהקליטה עלתה** (סקירה שלישית, ק-ג). `invoices-ingest` מייבאת עכשיו מודול של Node (`node:async_hooks`), לראשונה. אם הוא לא נטען, הפונקציה כולה לא עולה. בסופבייס: Edge Functions ← `invoices-ingest` ← **Logs**. לחפש שגיאה כמו `Cannot find module`, `async_hooks` או `boot error`. ואז בקשה בלי מפתח לכל ארבע הפונקציות (ב-`spec/DEPLOY-STEP9-POWERSHELL.md`): פונקציה שעלתה עונה `401`, ופונקציה שלא עלתה עונה `500` או `503`. הבקשה לא נוגעת בתיבה, ולכן לא משנה את צילום ה"אחרי". אם יש שגיאת טעינה, עוצרים ושולחים לי. החזרה: פריסה מחדש של `invoices-ingest` מהתגית `before-big-update` (§2).

**10. מיד אחרי צעד 9, בעורך:**
```
20261106000000_employee_line_items_mask.sql
20261201020000_mask_prices_everywhere.sql
20261128020000_delivery_notes_no_approvals.sql
```
- שתי הראשונות מסתירות מחירים מהעובדות. `hadas-api` החדש מחזיר מחירים שמורים כשעובדת עורכת, ולכן הוא כבר חייב להיות באוויר (ממצא 3).
- השלישית מוסיפה CHECK על שלב התעודה, ש-`hadas-api` הישן היה נכשל בו.

**11. פרונט:**
- **Vercel:**
  1. לפתוח PR מ-`fix/stage1-quick-wins` ל-`main` ולמזג.
  2. לוודא שהגרסה החיה באמת התחלפה ושמופיע השם "הדס".
  3. אם Vercel לא הפעיל בנייה: Deployments ← Create Deployment (`docs/08`).
- **דמו:** `npm run deploy:demo` מהשרת. אני מריץ, באישורך.

**12. רק עכשיו** `20261201060000_returns_revoke_base.sql`. הפרונט החדש קורא את `returns_v`, אז אפשר לסגור את הטבלה עצמה (ממצא 12). לרענן את המסך בדפדפן ולוודא שמסך החזרות נטען.

**13. רישום המיגרציות.** מיגרציה שרצה בעורך לא נרשמת בהיסטוריה של סופבייס, ו-`db push` הבא היה מנסה להריץ אותה שוב. מהמחשב שלך:
```bash
for v in 20261106000000 20261125000000 20261125010000 20261125020000 20261125030000 20261125040000 \
         20261125050000 20261125060000 20261128000000 20261128010000 20261128020000 20261128030000 \
         20261128100700 20261129000000 20261129010000 20261129020000 20261129030000 20261129040000 \
         20261201000000 20261201005000 20261201010000 20261201020000 20261201030000 \
         20261201040000 20261201060000 20261201070000; do
  supabase migration repair --status applied $v --project-ref jcwphkuwwuxvjibmvgdh
done
```

### שלב ד — לוודא

**14. צילום מצב "אחרי":** 2.1, 2.2 ו-2.3, לקבצים `snapshot-after-*.csv`.

**15. השוואה.** אפשר לשלוח לי את שני הצילומים.

| מה | מה צפוי |
|---|---|
| `fingerprint` ויתרות | **זהים**, חוץ מספקים עם זוג **בסכום זהה** מצעד 7. אצלם היתרה יורדת בדיוק בסכום החשבונית המאוחרת. זוגות בסכום שונה לא משנים יתרה. כל הפרש אחר: עוצרים |
| `invoices` | אותן שורות ואותם סכומים. רק הזוגות בסכום זהה עוברים לדלי "· כפולה" |
| `payments` | כל מה שלא `cancelled` עובר ל-`paid`. מספר השורות והסכום הכולל זהים |
| `delivery_notes` | `awaiting_approval` עובר ל-`in_ledger / archived`. אותו מספר שורות |
| `orders` | `order_partial` עובר ל-`order_arrived` (בבדיקה המקדימה יצא 0) |
| `returns` | שלושה מצבים: `זוכתה` / `נדחתה` / `ממתינה לזיכוי`. מספר ה"ממתינה" שנוסף שווה למספר בבדיקה 0.2 |
| `vendor_statements` | `matched` / `mismatch` עוברים ל-`needs_review` |
| `alerts (open)` | נוספות התראות `invoice_duplicate`, אחת לכל זוג מצעד 7 |

**16. ריצת ההתאמות, ידנית ולפני יום ראשון** (ממצא 9). הריצה המתוזמנת הראשונה הייתה כותבת בכל ההיסטוריה בלי שמישהו ראה אותה. אז קודם:
```sql
select jobname, schedule, active from cron.job where jobname like 'matching%';
select key, value from public.app_settings where key in ('matching_start_date', 'payment_auto_match');
```
- **אם `matching-weekly-cron` לא מופיע:** להריץ את `SCHEDULE-MATCHING-RUN.sql`, ורק אחרי הריצה הידנית למטה.
- **אם אין `matching_start_date`:** הריצה לא עושה כלום. מגדירים אותו בהגדרות ← התאמות. לבחור תאריך מאוחר מספיק, למשל תחילת החודש.
- **ואז:** הגדרות ← התאמות ← **"הרץ עכשיו"**. לעבור על "מה נשאר פתוח, ולמה" ועל מה שנסגר (תשלומים↔חשבוניות, תעודות, זיכויים↔החזרות).
- **רק אם התוצאה נראית נכון,** התזמון השבועי נשאר פעיל. אם לא:
  ```sql
  select cron.alter_job((select jobid from cron.job where jobname = 'matching-weekly-cron'), active := false);
  ```

**17. תחזוקה:**
- **ניקוי היומן:** להריץ שוב ושוב עד `DELETE 0`:
  ```sql
  delete from public.system_logs where id in (
    select id from public.system_logs where "timestamp" < now() - interval '30 days' limit 50000);
  ```
  ואז **בהרצה נפרדת, לבד**: `vacuum full public.system_logs;`. הטבלה ננעלת לדקה-שתיים.
- **תזמונים:** להריץ את `SCHEDULE-LOG-RETENTION.sql`.
- **גיבוי יומי:** `select cron.alter_job((select jobid from cron.job where jobname = 'backup-weekly-cron'), schedule := '0 1 * * *');`. השם נשאר "weekly" בכוונה.

**18. חשבונית לבדיקה** (הקליטה עדיין כבויה):
1. מכתובת מייל שלך, לשלוח חשבונית PDF לתיבת הקליטה עם התווית "מסמכים מספקים".
2. להפעיל קליטה אחת ידנית, ב-SQL:
   ```sql
   do $$ declare c text; begin
     select command into c from cron.job where jobname = 'invoices-ingest-cron';
     execute c;
   end $$;
   ```
   זו בדיוק הפקודה של התזמון, שרצה פעם אחת. המפתח נשאר במסד ולא מוצג. אחרי חצי דקה:
   ```sql
   select status_code, left(content::text, 300) as reply from net._http_response order by created desc limit 1;
   ```
   צפוי `200`.
3. לבדוק:
   - ספק, סכום ותאריך נכונים.
   - הקובץ נפתח.
   - הקובץ נמצא בתיקייה הנכונה בדרייב. זה מאמת את `DRIVE_ROOT_FOLDER_ID`.
4. למחוק את החשבונית, ולבדוק שנוספה שורה: `select * from public.deletion_log order by deleted_at desc limit 3;`.
5. בטאבלט: לצלם מסמך שכבר נמצא במערכת, ולראות "החשבונית כבר במערכת ✓".
6. **כעובדת:** לפתוח את מסך החזרות ואת כרטיס הספק, ולוודא שאין שום סכום.
7. "גיבוי עכשיו" נוסף, ולוודא שנוצרה התיקייה "קבצים מהאחסון".

**19. הדלקה:**
```sql
select cron.alter_job((select jobid from cron.job where jobname = 'invoices-ingest-cron'), active := true);
```
אחרי 10 דקות צריכה להופיע ביומן הפעילות ריצה אוטומטית, ולא התראת "משימה אוטומטית נכשלת". מכאן העובדות יכולות לחזור לעבוד.

**20. בדיקת הרשאות אחרונה** (סקירה שנייה, ח-2). פונקציה מסוג SECURITY DEFINER רצה בהרשאות הבעלים ועוקפת RLS. אף אחת לא אמורה להיות פתוחה ל-anon. ל-authenticated מותרות רק `current_user_role` ו-`get_my_role`.
```sql
select p.oid::regprocedure as function,
       has_function_privilege('anon',          p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef
order by 1;
```
**צפוי:** `current_user_role` ו-`get_my_role` — `false` ב-anon ו-`true` ב-authenticated (כל מדיניות RLS וכל view קוראים ל-`current_user_role`, ומשתמשת מחוברת צריכה אותה; anon לא). כל השאר `false` בשתי העמודות. אם משהו אחר פתוח, שולחים לי את התוצאה.
ובנוסף:
```sql
select relrowsecurity from pg_class where relname = 'system_logs';          -- true
select has_table_privilege('anon', 'public.system_logs', 'select');        -- false
select has_table_privilege('authenticated', 'public.returns', 'select');   -- false
```

---

## 2. אם משהו משתבש — לפי מה ומתי

**חזרה מלאה אחרי צעד 8 (ממצא 8).** הקוד הישן מול המסד החדש **לא** עובד:
- הוא כותב `order_partial` ו-`awaiting_approval`, וה-CHECK החדשים חוסמים את זה.
- הקליטה הישנה מחפשת החזרה פתוחה לפי `status <> 'הסתיים'`. אחרי המיגרציה אף החזרה לא בסטטוס הזה, אז זיכוי הבא היה דורס את ההחזרה האחרונה של הספק.

לכן **מחזירים קודם את המסד, ורק אחר כך את הקוד**, בסדר הזה:

1. **לעצור את הקליטה** (צעד 2), אם היא דולקת.
2. **CHECK ישנים בחזרה:**
   ```sql
   alter table public.orders drop constraint if exists orders_status_check;
   alter table public.orders add constraint orders_status_check
     check (status in ('order_waiting', 'order_arrived', 'order_partial'));
   alter table public.delivery_notes drop constraint if exists delivery_notes_stage_check;
   alter table public.delivery_notes add constraint delivery_notes_stage_check
     check (stage in ('awaiting_goods', 'awaiting_invoice', 'awaiting_approval', 'in_ledger'));
   ```
3. **הערכים שנדרסו:** להדביק בעורך את התוכן של `export-1` עד `export-7`, עמודה אחת של פקודות UPDATE. **`export-7` (החזרות) הוא החשוב ביותר**, כי בלעדיו הקליטה הישנה תדרוס החזרות.
4. **כפילויות לאחור.** קודם מורידים את האינדקס, כי שחרור סימון בלעדיו נכשל ב-23505 (סקירה שנייה, ח5). הקוד הישן גם לא מכיר אותו, וזו בדיוק השמטה השקטה של ממצא 6:
   ```sql
   drop index if exists public.invoices_supplier_number_unique;
   update public.invoices set is_duplicate = false, duplicate_ok = false where id in (
     select payload->>'invoiceId' from public.alerts where payload->>'raisedBy' = 'retro-duplicates');
   delete from public.alerts where payload->>'raisedBy' = 'retro-duplicates';
   ```
5. **החזרות לטבלה עצמה** (אם צעד 12 רץ): `grant select on public.returns to authenticated;`. ברירת המחדל הישנה של הסטטוס: `alter table public.returns alter column status set default 'בטיפול';`.
5א. **ה-views בלי מסכת המחירים** (ח6): להריץ את `supabase/ROLLBACK-VIEWS.sql`. בלי זה, ה-`setLineItems` הישן שומר את הטקסט הממוסך של עובדת מעל המחירים.
5ב. **התזמונים החדשים:**
   ```sql
   select cron.unschedule(jobname) from cron.job
    where jobname in ('job-health-watch', 'system-logs-retention', 'db-size-watch', 'cron-history-retention');
   select cron.alter_job((select jobid from cron.job where jobname = 'backup-weekly-cron'), schedule := '0 1 * * 1');
   ```
   להחליט אם להשבית את `matching-weekly-cron`: `/matching/run` לא קיים בקוד הישן.
6. **רק עכשיו הקוד:**
   - **פרונט:** ב-Vercel ← Deployments ← הפריסה הקודמת ← Promote.
   - **פונקציות:** `git checkout before-big-update -- supabase/functions`, ואז deploy לכל אחת. הפונקציות הישנות מכילות את מזהה הדרייב בקוד, אז הן עובדות גם בלי המשתנה.

**מה לא צריך להחזיר:**
- טבלאות ועמודות חדשות לא מפריעות לקוד הישן. גם `merge_suppliers` החדשה (אותה חתימה) ו-RLS על `system_logs` (המנהלת עדיין קוראת).
- העמודות `approved_at` / `approved_by` לא קיימות בפרודקשן, ו-`main` לא קורא אותן.

| קרה ב... | מה עושים |
|---|---|
| צעדים 1–6 | שום דבר לא השתנה. מדליקים את הקליטה (צעד 19) |
| צעד 7 | צעד 4 ברשימה למעלה |
| צעד 8 (מיגרציה נכשלה) | עוצרים ושולחים לי את השגיאה. כל מיגרציה בטרנזקציה, אז זו שנכשלה לא השאירה כלום |
| צעדים 9–12 | חזרה מלאה, הרשימה למעלה |
| השוואה בצעד 15 לא תואמת | לא מדליקים את הקליטה. שולחים לי את שני הצילומים |
| ריצת ההתאמות בצעד 16 נראית לא נכון | מכבים את התזמון השבועי (צעד 16). מה שנסגר אפשר לבטל ידנית: "ביטול" על סימון ששולם, או "ביטול קישור" בתעודה |
| הכול אבוד | `scripts/restore-backup.mjs` עם הגיבוי מצעד 3 (§0.6), עם `--confirm=jcwphkuwwuxvjibmvgdh`. רק אחרי שמדברים |
