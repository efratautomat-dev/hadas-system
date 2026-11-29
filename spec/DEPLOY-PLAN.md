# תוכנית פריסה: העדכון הגדול (ענף `fix/stage1-quick-wins`)

> נכתב 30.11.2026. נקודת חזרה בגיט: התגית `before-big-update` (= `origin/main` ‏5756d1d, מה שרץ היום בפרודקשן).
> רשימת הבדיקות המלאה: `spec/TESTS-BIG-UPDATE.md`.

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
| ג'ימייל | **לא מחובר** | מחובר (תיבת הקליטה) |
| דרייב | **לא מחובר** | מחובר |
| תזמונים (pg_cron) | לא ידוע. יש לבדוק בשאילתה למטה | קליטה כל 5 דק', גיבוי, התאמות (תשלומים כבוי מ-29.11) |
| מי פורס אליו | רק מהמחשב של בעלת העסק (ה-CLI של Supabase לא מחובר לשרת הזה) | אותו דבר |

⚠️ **אסור לחבר את סביבת הבדיקות לג'ימייל או לדרייב בלי לשנות שני דברים קבועים בקוד:**
- תיקיית השורש בדרייב קבועה בקוד, ב-`_shared/drive-filing.ts` (`DRIVE_ROOT_ID`). זו התיקייה של **הפרודקשן**.
- הכתובת שקליטת התשלומים קוראת ממנה קבועה בקוד (`payments-ingest`, ‏`to:h8420785+payments@gmail.com`). זו התיבה של **הפרודקשן**.

אם נחבר את הבדיקות לגוגל כמו שהקוד עכשיו, הן יכתבו לדרייב של הדס ויקראו מהתיבה שלה.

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
| "הצג עוד 100" | רק אם יש מעל 100 שורות. אם אין, אפשר להכניס שורות בדיקה |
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

---

## 1. סדר הפריסה

1. **גיבוי עכשיו** + לכבות את `invoices-ingest-cron` (סעיף 0.4).
2. `FLAG-RETRO-DUPLICATES.sql`: שלב 1 (לראות את הזוגות), ואז שלב 2 (לסמן).
3. מיגרציות, **חוץ מ-`20261128020000_delivery_notes_no_approvals`**: `supabase db push`, או להריץ אחת-אחת.
4. פונקציות: `invoices-ingest`, `payments-ingest`, `hadas-api`, `backup-run`.
5. פרונט: מיזוג ל-`main` (Vercel) + `npm run deploy:demo`. לוודא שהבאנדל החי התעדכן (ראו `docs/08`).
6. רק עכשיו: `20261128020000_delivery_notes_no_approvals`.
7. ניקוי היומן (DELETE במנות + `VACUUM FULL`), ואז `SCHEDULE-LOG-RETENTION.sql`.
8. גיבוי ליומי: `cron.alter_job(..., schedule := '0 1 * * *')`.
9. בדיקות הפרודקשן בסעיף 0.4, ואז להחזיר את `invoices-ingest-cron` ל-`active := true`.
