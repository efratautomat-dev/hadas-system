# החלפת המפתח `HADAS_API_KEY` (01.12.2026)

> **למה:** ב-Vercel הוגדר המשתנה `VITE_HADAS_API_KEY`, ו-`brand.config.ts` קרא את כל `import.meta.env` כאובייקט אחד. לכן המשתנה נכנס לקוד הציבורי של האתר, והמצב הזה קדם לעדכון הגדול. חייבים להניח שהמפתח ידוע.
> **מתי:** הערב, לפני צעד 19 (הקליטה כבויה). צעדים ר1–ר4 צמודים זה לזה. אסור לעצור באמצע.
> **אין עברית באף פקודה כאן.**

## איפה המפתח נמצא

| מקום | מה עושים |
|---|---|
| סוד בסופבייס `HADAS_API_KEY` (hadas-system) | **להחליף** (ר2). כל הפונקציות קוראות אותו: hadas-api, invoices-ingest, payments-ingest, backup-run, suppliers-list |
| פקודות התזמון ב-`cron.job` (`invoices-ingest-cron`, `backup-weekly-cron`, `payments-ingest-cron`, ובעתיד `matching-weekly-cron`) | **להחליף** (ר3). המפתח כתוב בתוך כל פקודה |
| Vercel: `VITE_HADAS_API_KEY` | **למחוק** (ר5). אף קוד לא משתמש בו מאז `bc6960f`, שבו הפרונט עבר ל-JWT |
| n8n, הזרימה הישנה | **לבדוק** (ר6). לפי התיעוד היא קוראת ל-hadas-api עם `x-hadas-key`. אם היא עדיין פעילה, להחליף את המפתח שם |
| ביזיבוקס | לא רלוונטי. הייצוא שם הוא קובץ, בלי API |
| הטאבלטים, אפליקציית Android | לא רלוונטי. הם נכנסים עם משתמש (JWT), בלי מפתח |
| `.env` במחשב שלך (`hadas-deploy`), אם יש בו `HADAS_API_KEY` | להחליף בערך החדש, או למחוק אם לא בשימוש |
| `.env` בשרת של Claude | מצביע על **TEST** (hadas-dev). לא נוגעים |

---

## ר1. מייצרים מפתח חדש (במחשב שלך, PowerShell)

המפתח נכתב **ללוח ההעתקה בלבד**. הוא לא מוצג על המסך ולא עובר דרכי.

```powershell
$b = New-Object byte[] 36; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $k = "hds_" + (([Convert]::ToBase64String($b)) -replace '[+/=]', ''); Set-Clipboard -Value $k; "new key in clipboard, length " + $k.Length + ", starts " + $k.Substring(0, 8)
```

✔ התשובה תהיה למשל `new key in clipboard, length 52, starts hds_Ab3x`. **לרשום לעצמך את 8 התווים הראשונים**, הם ישמשו לבדיקה. לא לשמור את המפתח בקובץ.

**לפני שממשיכים, שומרים גם את המפתח הישן לבדיקה בצעד ר4:** ב-Vercel ← Settings ← Environment Variables ← `VITE_HADAS_API_KEY` ← העין (Reveal) ← להעתיק לפנקס זמני. **אחרי ר4 מוחקים אותו משם.**

## ר2. הסוד בסופבייס

1. supabase.com ← **hadas-system** ← Edge Functions ← **Secrets**.
2. השורה `HADAS_API_KEY` ← עריכה (או Add new secret באותו שם, שידרוס את הקיים).
3. Value: הדבקה מהלוח (Ctrl+V). שמירה.

הפונקציות קוראות את הסוד בכל הפעלה, כך שלא צריך לפרוס אותן מחדש.

## ר3. פקודות התזמון (עורך ה-SQL של hadas-system)

1. מדביקים את הפקודה הבאה.
2. **מחליפים את `PASTE_NEW_KEY_HERE` במפתח מהלוח.** הוא נשאר בין הגרשיים.
3. מריצים.

הפקודה מחליפה את המפתח בכל משימה שיש בה `x-hadas-key`, ולא מציגה אף מפתח.
```sql
do $$
declare j record; newkey text := 'PASTE_NEW_KEY_HERE'; n int := 0;
begin
  if newkey !~ '^hds_[A-Za-z0-9]{30,}$' then raise exception 'paste the new key first (it must start with hds_)'; end if;
  for j in select jobid, jobname, command from cron.job where command like '%x-hadas-key%' loop
    perform cron.alter_job(j.jobid, command := regexp_replace(j.command, $re$('x-hadas-key',\s*')[^']*(')$re$, '\1' || newkey || '\2'));
    raise notice 'updated: %', j.jobname;
    n := n + 1;
  end loop;
  raise notice '% job(s) updated', n;
end $$;
```

**בדיקה.** מוצגים רק 8 התווים הראשונים, שאפשר להשוות למה שרשמת בצעד ר1:
```sql
select jobname, active,
       left((regexp_match(command, $re$'x-hadas-key',\s*'([^']+)'$re$))[1], 8) as key_starts,
       length((regexp_match(command, $re$'x-hadas-key',\s*'([^']+)'$re$))[1]) as key_length
from cron.job where command like '%x-hadas-key%' order by jobname;
```
✔ בכל השורות `key_starts` שווה ל-8 התווים שרשמת, והאורך זהה.
✘ שורה עם `key_starts` ריק אומרת שהמפתח כתוב בפקודה הזו בפורמט אחר. שולחים לי את שם המשימה, **בלי** את הפקודה.

## ר4. לוודא: החדש עובד, הישן כבר לא (PowerShell)

בדיקה בקריאה בלבד: רשימת המסמכים החונים.

**החדש** (המפתח עדיין בלוח מצעד ר1; אם הלוח התחלף, מעתיקים אותו שוב מהשדה בסופבייס):
```powershell
$k = (Get-Clipboard | Out-String).Trim(); try { $r = Invoke-WebRequest -Uri "https://jcwphkuwwuxvjibmvgdh.supabase.co/functions/v1/hadas-api/ingest/parked" -Headers @{ "x-hadas-key" = $k } -UseBasicParsing; "new key: " + $r.StatusCode } catch { "new key: " + $_.Exception.Response.StatusCode.value__ }
```
✔ `new key: 200`

**הישן:** מעתיקים את המפתח הישן מהפנקס הזמני ללוח, ואז:
```powershell
$k = (Get-Clipboard | Out-String).Trim(); try { $r = Invoke-WebRequest -Uri "https://jcwphkuwwuxvjibmvgdh.supabase.co/functions/v1/hadas-api/ingest/parked" -Headers @{ "x-hadas-key" = $k } -UseBasicParsing; "old key: " + $r.StatusCode } catch { "old key: " + $_.Exception.Response.StatusCode.value__ }
```
✔ `old key: 401`. **עכשיו למחוק את המפתח הישן מהפנקס.**

**והתזמונים, עם המפתח החדש שבתוכם.** הגיבוי עובר דרך hadas-api ל-backup-run:
- במערכת, הגדרות ← גיבוי ← "גיבוי עכשיו". הגיבוי צריך להסתיים ב-ok.
- הקליטה תיבדק בצעד 18. פקודת התזמון שרצה שם פעם אחת צריכה להחזיר `200` ולא `401`.

## ר5. Vercel: מחיקת המשתנה ופריסה בלעדיו

1. Vercel ← הפרויקט ← Settings ← Environment Variables ← `VITE_HADAS_API_KEY` ← ⋯ ← **Remove**, **בכל הסביבות** (Production, Preview, Development).
2. Deployments ← הפריסה האחרונה של Production ← ⋯ ← **Redeploy**.
3. כשהפריסה מסתיימת, כתבי לי. אבדוק מהשרת שהמשתנה כבר לא בקוד החי.

**תיקון הקוד:** `brand.config` קורא עכשיו כל משתנה בשמו, כך שגם משתנה `VITE_*` עתידי לא ייכנס לקוד בטעות. התיקון נמצא בענף `fix/post-deploy-polish` ונכנס במיזוג שלו, אחרי צעד 20. המחיקה והפריסה בצעד הזה כבר מוציאות את המפתח מהאתר.

## ר6. מחוץ למערכת

- **n8n:** אם הזרימה הישנה עדיין רצה, צריך לעדכן את הכותרת `x-hadas-key` ב-HTTP Request nodes (או ב-Credentials) למפתח החדש. אם היא כבר לא בשימוש, אין מה לעשות. כדאי להשבית אותה.
- **`.env` במחשב שלך:** אם יש בו `HADAS_API_KEY`, לעדכן אותו.
