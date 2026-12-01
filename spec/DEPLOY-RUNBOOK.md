# פריסת העדכון הגדול: סיכום וההנחיות לביצוע

> עודכן 01.12.2026. ענף `fix/stage1-quick-wins`. הקובץ הזה מרכז את הסיכום ואת ההנחיות לכל הצעדים שנשארו.
> הרקע המלא נמצא ב-`spec/DEPLOY-PLAN.md`, וכל השאילתות ב-`supabase/DEPLOY-SAFETY-NET.sql`.

---

## א. סיכום: מה נכנס בעדכון

- **שלבים 1–6** (29–30.11):
  - תיקוני נכונות, ביצועים ותקלות שקטות.
  - עיצוב v2.
  - גיבוי יומי עם ניקוי של גיבויים ישנים.
  - יומן מחיקות (`deletion_log`).
  - התראות על משימות אוטומטיות שנכשלות.
- **ממצאי השמישות** מ-29.11:
  - כרטסת בלשוניות.
  - חלון אחד לאישור חשבונית ולהשוואת כפולות.
  - חיפוש מלא אצל העובדת.
  - "סמני שולם" רק בתוך החשבונית ובהגדרות ← התאמות.
- **אין יותר ערכים של הדס בקוד.** השם, הלוגו, המייל ותיקיית הדרייב מגיעים ממשתני סביבה.
- **שלוש סקירות קוד**, כולן טופלו. החלטות שנקבעו בדרך:
  - **סכומים:** עובדות לא רואות סכומים, וזה נאכף במסד עצמו.
  - **קובצי מקור:** עובדות כן פותחות אותם.
  - **`system_logs`:** למנהלת בלבד.
  - **כפולות:** מסומנות רק כשהסכום זהה. כשהסכום שונה, נשלחת התראה בלבד.
  - **מיזוג ספקים:** נחסם כשבכרטיס שמוסר יש יתרת פתיחה, הסדר תשלום או איפוס כרטסת.
  - **מסך הבית:** ה-Dashboard הקלאסי נשאר. מסך הבית החדש עם המשימות נמצא רק בדמו.
  - **`drive-reconcile`:** נמחק.

**איך פורסים:**
- אין CI. Vercel בונה לבד כשמשהו נכנס ל-`main`.
- הדמו מתעדכן בפקודה `npm run deploy:demo`, מהשרת.
- את המיגרציות מריצים בעורך ה-SQL של סופבייס.
- את הפונקציות פורסים דרך ה-CLI, מהמחשב שלך.

---

## ב. כללים לאורך כל הפריסה

1. **עברית בתוך SQL מתהפכת כשמעתיקים מהטרמינל.** לכן:
   - **קבצים** מריצים מהתצוגה הגולמית ב-GitHub (Ctrl+A, Ctrl+C, הדבקה בעורך של סופבייס). הקישורים מופיעים בכל צעד. הבסיס:
     `https://github.com/efratautomat-dev/hadas-system/raw/fix/stage1-quick-wins/`
   - **שאילתות** בקובץ הזה: שורה שיש בה עברית מסומנת ⚠️ עברית. אם אין סימון, אין עברית ומותר להעתיק.
2. **כל ה-SQL מורץ בעורך של hadas-system** (`jcwphkuwwuxvjibmvgdh`), לא של hadas-dev.
3. **העובדות לא עובדות במערכת מצעד 8 ועד צעד 19.**
4. **משהו לא כצפוי?** עוצרים ושולחים לי. עד צעד 7 שום דבר בלתי הפיך עוד לא קרה.
5. **כל CSV נשמר באותה תיקיית פריסה**, ליד ה-zip של הגיבוי.

---

## ג. מה כבר בוצע

| צעד | מצב | תוצאה |
|---|---|---|
| 1. משתני סביבה | ✅ | חמישה `VITE_BRAND_*` ב-Vercel (Production), `DRIVE_ROOT_FOLDER_ID` בסודות |
| 2. כיבוי הקליטה | ✅ | `cron-before.csv`: backup ‏true, ingest ‏true, payments ‏false. אחרי הכיבוי ingest = false |
| 3. גיבוי טרי | ✅ | 18:48 UTC, ‏ok, יש manifest, ה-zip שמור |
| 4. בדיקה מקדימה | ✅ | 0.1 תקין. 0.2: תשלומים pending ‏100, תעודות 7, כרטסות 18, החזרות 9 (כולן "בטיפול", אף אחת לא תיפתח מחדש), כפולות לאחור עם סכום זהה: 2, עם סכום שונה: 0, זוגות: 4 |
| 5. ייצוא | ⏳ בביצוע | |

---

## ד. הצעדים שנשארו

### צעד 5: ייצוא (8 קבצים, בלי עברית)
מריצים כל שאילתה לבד ושומרים כ-CSV (Results ← Download ← CSV) בשם שמופיע מעליה. גם תוצאה ריקה שומרים.

| קובץ | שורות צפויות |
|---|---|
| export-1-payments-status.csv | 100 |
| export-2-orders-status.csv | 0 |
| export-3-delivery-notes-stage.csv | 7 |
| export-4-app-settings.csv | 0 |
| export-5-statement-alerts.csv | 0 |
| export-6-vendor-statements.csv | 18 |
| export-7-returns-status.csv | 9 |
| export-8-invoices-is-duplicate.csv | לפחות 4 |

```sql
-- export-1-payments-status.csv
select format('update public.payments set status = %L where id = %L;', status, id) as rollback_sql
from public.payments where status is null or status not in ('paid', 'cancelled') order by id;
```
```sql
-- export-2-orders-status.csv
select format('update public.orders set status = %L where id = %L;', status, id) as rollback_sql
from public.orders where status = 'order_partial' order by id;
```
```sql
-- export-3-delivery-notes-stage.csv
select format('update public.delivery_notes set stage = %L, status = %L where id = %L;', stage, status, id) as rollback_sql
from public.delivery_notes where stage = 'awaiting_approval' order by id;
```
```sql
-- export-4-app-settings.csv
select format('insert into public.app_settings (key, value) values (%L, %L) on conflict (key) do update set value = excluded.value;', key, value) as rollback_sql
from public.app_settings where key in ('dn_match_mode', 'dn_hide_pending') order by key;
```
```sql
-- export-5-statement-alerts.csv
select format('update public.alerts set status = %L, resolved_at = %L where id = %L;', status, resolved_at, id) as rollback_sql
from public.alerts where type = 'statement_mismatch' and status is distinct from 'resolved' order by id;
```
```sql
-- export-6-vendor-statements.csv
select format('update public.vendor_statements set status = %L where id = %L;', status, id) as rollback_sql
from public.vendor_statements where status in ('matched', 'mismatch') order by id;
```
```sql
-- export-7-returns-status.csv
select format('update public.returns set status = %L where id = %L;', status, id) as rollback_sql
from public.returns order by id;
```
```sql
-- export-8-invoices-is-duplicate.csv
select format('update public.invoices set is_duplicate = %L where id = %L;', coalesce(is_duplicate, false), id) as rollback_sql
from public.invoices i
where i.supplier_id is not null and btrim(coalesce(i.invoice_number, '')) <> ''
  and (i.supplier_id, btrim(i.invoice_number)) in (
    select supplier_id, btrim(invoice_number) from public.invoices
    where supplier_id is not null and btrim(coalesce(invoice_number, '')) <> ''
    group by 1, 2 having count(*) > 1)
order by id;
```
⚠️ **ב-export-7 עצמו יש עברית** (הסטטוס "בטיפול"). אם תצטרכי להחזיר ממנו, פותחים את ה-CSV בעורך טקסט, ולא מעתיקים אותו מהטרמינל.

### צעד 6: צילום מצב "לפני" (3 קבצים, בלי עברית)
מתוך `supabase/DEPLOY-SAFETY-NET.sql`, סעיף §2: שאילתות 2.1, 2.2 ו-2.3. מעתיקים אותן מהקישור:
`https://github.com/efratautomat-dev/hadas-system/raw/fix/stage1-quick-wins/supabase/DEPLOY-SAFETY-NET.sql`
- 2.1 נשמרת כ-`snapshot-before-balances.csv`: יתרה לכל ספק.
- 2.2 נשמרת כ-`snapshot-before-fingerprint.csv`: שורה אחת עם טביעת אצבע של כל היתרות.
- 2.3 נשמרת כ-`snapshot-before-counts.csv`: ספירות לפי סטטוס.

### צעד 7: כפילויות לאחור ⚠️ עברית (בשלב 2)
1. **שלב 1, קריאה בלבד:**
   `…/raw/fix/stage1-quick-wins/supabase/FLAG-RETRO-DUPLICATES.sql`. שומרים את התוצאה כ-`flag-retro-pairs.csv`. צפויות 4 שורות, כלומר 2 זוגות.
2. **שלב 2, פועל:**
   `…/raw/fix/stage1-quick-wins/supabase/FLAG-RETRO-DUPLICATES-STEP2.sql`. **רק מהקישור, כי יש בו טקסט התראות בעברית.**
   - **צפוי:** בשני הזוגות הסכום זהה, ולכן 2 חשבוניות יסומנו ככפולות ויצאו מהיתרה, ונפתחות 2 התראות.
   - **בדיקה אחרי ההרצה:**
     ```sql
     select payload->>'sameAmount' as same_amount, count(*) from public.alerts
     where payload->>'raisedBy' = 'retro-duplicates' group by 1;
     ```
     התוצאה צריכה להיות `true | 2`.

### צעד 8: מיגרציות, קבוצה ראשונה (22 קבצים, אחד-אחד ובסדר הזה)
כל קובץ מריצים מהקישור `…/raw/fix/stage1-quick-wins/supabase/migrations/<שם הקובץ>`. כל אחד רץ בטרנזקציה אחת, אז אם אחד נכשל, הוא לא משאיר כלום באמצע. עוצרים ושולחים לי את השגיאה.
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
20261128100700_return_three_states.sql              ⚠️ עברית
20261129000000_invoice_number_unique.sql
20261129010000_deletion_log.sql
20261129020000_storage_backup_files.sql
20261129030000_backup_runs_pruned.sql
20261129040000_job_health.sql
20261201000000_merge_suppliers_complete.sql         ⚠️ עברית
20261201005000_mask_prices_function.sql             ⚠️ עברית
20261201010000_employee_returns_mask.sql
20261201030000_revoke_backup_inventory.sql
20261201040000_grants_and_system_logs.sql
20261201070000_ingest_failures_first_failed.sql
```
ההוראה לכולם זהה: להעתיק רק מהקישור. הסימון ⚠️ מזכיר במיוחד את הקבצים שבהם העתקה מהטרמינל תשבש נתונים.

### צעד 9: פריסת פונקציות (מהמחשב שלך, בתיקיית הריפו, על הענף)
```bash
git fetch && git checkout fix/stage1-quick-wins && git pull
supabase functions deploy hadas-api        --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy invoices-ingest  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy payments-ingest  --project-ref jcwphkuwwuxvjibmvgdh
supabase functions deploy backup-run       --project-ref jcwphkuwwuxvjibmvgdh
supabase functions list --project-ref jcwphkuwwuxvjibmvgdh
```
ואם ברשימה מופיעות `drive-reconcile`, `drive-probe` או `drive-migrate`:
```bash
supabase functions delete drive-reconcile --project-ref jcwphkuwwuxvjibmvgdh
supabase functions delete drive-probe     --project-ref jcwphkuwwuxvjibmvgdh
supabase functions delete drive-migrate   --project-ref jcwphkuwwuxvjibmvgdh
```

**9א. לוודא שהקליטה עלתה:**
1. בסופבייס: Edge Functions ← `invoices-ingest` ← Logs.
2. לחפש שגיאה על `async_hooks`, `Cannot find module` או `boot error`. אם יש כזו, עוצרים ושולחים לי.
3. (בדיקת העלייה נעשית ב-PowerShell, בלי לגעת בתיבה. ראו צעד 9 ב-`spec/DEPLOY-STEP9-POWERSHELL.md`.)

### צעד 10: מיד אחרי צעד 9, שלוש מיגרציות
```
20261106000000_employee_line_items_mask.sql         ⚠️ עברית
20261201020000_mask_prices_everywhere.sql           ⚠️ עברית
20261128020000_delivery_notes_no_approvals.sql
```
מהקישור הגולמי, אחת-אחת.

### צעד 11: פרונט
1. **Vercel:**
   - ב-GitHub, לפתוח PR מ-`fix/stage1-quick-wins` ל-`main` ולמזג.
   - לחכות שהבנייה תסתיים ב-Vercel (Deployments).
   - לפתוח את המערכת ולוודא: מופיע השם "הדס", מסך הבית הוא ה-Dashboard הקלאסי, והעיצוב החדש.
   - אם Vercel לא הפעיל בנייה: Deployments ← Create Deployment, מ-`main`.
2. **דמו:** אני מריץ `npm run deploy:demo`, אחרי שתאשרי.

### צעד 12: סגירת הקריאה הישירה מטבלת ההחזרות
`…/raw/fix/stage1-quick-wins/supabase/migrations/20261201060000_returns_revoke_base.sql`
אחרי ההרצה: לרענן את המערכת ולוודא שמסך החזרות נטען.

### צעד 13: לרשום את המיגרציות כמי שרצו (מהמחשב שלך)
```bash
for v in 20261106000000 20261125000000 20261125010000 20261125020000 20261125030000 20261125040000 \
         20261125050000 20261125060000 20261128000000 20261128010000 20261128020000 20261128030000 \
         20261128100700 20261129000000 20261129010000 20261129020000 20261129030000 20261129040000 \
         20261201000000 20261201005000 20261201010000 20261201020000 20261201030000 \
         20261201040000 20261201060000 20261201070000; do
  supabase migration repair --status applied $v --project-ref jcwphkuwwuxvjibmvgdh
done
```

### צעד 14: צילום מצב "אחרי"
אותן שאילתות כמו בצעד 6 (2.1, 2.2, 2.3). שומרים כ-`snapshot-after-*.csv`.

### צעד 15: השוואה
אפשר לשלוח לי את שני הצילומים.

| מה | מה צפוי |
|---|---|
| טביעת אצבע ויתרות | זהות, חוץ מהספקים של שני הזוגות מצעד 7. אצלם היתרה יורדת בדיוק בסכום החשבונית הכפולה. כל הפרש אחר: עוצרים |
| חשבוניות | אותן שורות ואותם סכומים. 2 עוברות לדלי ` · duplicate` |
| תשלומים | 100 שורות pending עוברות ל-paid. הסכום הכולל זהה |
| תעודות | 7 בשלב `awaiting_approval` עוברות ל-`in_ledger / archived` |
| החזרות | 9 שורות. כולן עוברות מ"בטיפול" ל"ממתינה לזיכוי" |
| כרטסות | 18 עוברות ל-`needs_review` |
| התראות פתוחות | נוספות 2 התראות `invoice_duplicate` |

### צעד 16: ריצת התאמות ידנית, לפני יום ראשון
```sql
select key, value from public.app_settings where key in ('matching_start_date', 'payment_auto_match');
```
1. **אם אין `matching_start_date`:** מגדירים אותו בהגדרות ← התאמות. לבחור תאריך מאוחר מספיק, למשל תחילת החודש.
2. **מריצים:** הגדרות ← התאמות ← "הרץ עכשיו". עוברים על "מה נשאר פתוח, ולמה" ועל מה שנסגר.
3. **רק אם התוצאה נראית נכון:** מריצים את `…/raw/fix/stage1-quick-wins/supabase/SCHEDULE-MATCHING-RUN.sql`. בפרודקשן אין היום תזמון התאמות.

### צעד 17: תחזוקה
- **ניקוי היומן:** להריץ שוב ושוב, עד שמופיע `DELETE 0`:
  ```sql
  delete from public.system_logs where id in (
    select id from public.system_logs where "timestamp" < now() - interval '30 days' limit 50000);
  ```
  ואז, **בהרצה נפרדת ולבד**: `vacuum full public.system_logs;`
- **תזמונים חדשים:** ⚠️ עברית. רק מהקישור:
  `…/raw/fix/stage1-quick-wins/supabase/SCHEDULE-LOG-RETENTION.sql`
- **גיבוי יומי:**
  ```sql
  select cron.alter_job((select jobid from cron.job where jobname = 'backup-weekly-cron'), schedule := '0 1 * * *');
  ```

### צעד 18: חשבונית לבדיקה (הקליטה עדיין כבויה)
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
   - הקובץ נמצא בתיקייה הנכונה בדרייב.
4. למחוק את החשבונית, ולוודא שנוספה שורה:
   ```sql
   select * from public.deletion_log order by deleted_at desc limit 3;
   ```
5. בטאבלט: לצלם מסמך שכבר נמצא במערכת, ולוודא שמופיע "החשבונית כבר במערכת ✓".
6. כעובדת: לפתוח את מסך החזרות ואת כרטיס הספק, ולוודא שאין שום סכום.
7. "גיבוי עכשיו" נוסף, ולוודא שנוצרה התיקייה "קבצים מהאחסון".

### צעד 19: הדלקת הקליטה
```sql
select cron.alter_job((select jobid from cron.job where jobname = 'invoices-ingest-cron'), active := true);
```
אחרי 10 דקות צריכה להופיע ביומן הפעילות ריצה אוטומטית, בלי התראת "משימה אוטומטית נכשלת". מכאן העובדות יכולות לחזור לעבוד.

### צעד 20: בדיקת הרשאות אחרונה
```sql
select p.oid::regprocedure as function,
       has_function_privilege('anon',          p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef
order by 1;
```
**צפוי:**
- `current_user_role` ו-`get_my_role`: `false` ב-anon, `true` ב-authenticated.
- כל שאר הפונקציות: `false` בשתי העמודות.

ובנוסף:
```sql
select relrowsecurity from pg_class where relname = 'system_logs';          -- true
select has_table_privilege('anon', 'public.system_logs', 'select');        -- false
select has_table_privilege('authenticated', 'public.returns', 'select');   -- false
```

---

## ה. אם משהו משתבש

| קרה ב... | מה עושים |
|---|---|
| צעדים 5–6 | שום דבר לא השתנה. מדליקים את הקליטה (צעד 19) |
| צעד 7 | הפקודות בשלב 4 של `DEPLOY-PLAN.md` §2 |
| צעד 8 (מיגרציה נכשלה) | עוצרים ושולחים לי את השגיאה. זו שנכשלה לא השאירה כלום |
| צעדים 9–12 | **חזרה מלאה**, לפי הסדר ב-`DEPLOY-PLAN.md` §2: קודם המסד (CHECK ישנים, export-7, ביטול סימוני הכפולות אחרי `drop index`, `ROLLBACK-VIEWS.sql`, התזמונים), ורק אחר כך הקוד (Promote ב-Vercel, ופריסה מחדש מ-`before-big-update`) |
| ההשוואה בצעד 15 לא תואמת | לא מדליקים את הקליטה. שולחים לי את שני הצילומים |
| הכול אבוד | שחזור מה-zip של צעד 3, בעזרת `scripts/restore-backup.mjs`. רק אחרי שמדברים |
