# צעד 9: פריסת הפונקציות, מ-PowerShell (Windows)

> **בדרך הקבועה, כמו ב-`spec/DEPLOY-18-10.md` וב-`spec/STATUS.md` ("מלכודות שחוזרות"):**
> - מריצים מהמחשב שלך, ב-**PowerShell** (לא cmd ולא bash).
> - מתוך התיקייה `C:\Users\<user>\Desktop\hadas-deploy`, העותק הייעודי של הריפו לפריסה.
> - תמיד עם `--project-ref jcwphkuwwuxvjibmvgdh`.
>
> מריצים פקודה אחת בכל פעם, מסתכלים שעברה, ורק אז ממשיכים. אם משהו נכשל, מעתיקים את ההודעה ושולחים לי.

## 9.1 להביא את הקוד

```powershell
cd $HOME\Desktop\hadas-deploy
```
```powershell
git fetch origin
```
```powershell
git checkout fix/stage1-quick-wins
```
```powershell
git pull
```
```powershell
git log --oneline -1
```
✔ השורה צריכה להיות הקומיט האחרון בענף, או חדש ממנו.

## 9.2 ארבע הפונקציות, בסדר הזה

`hadas-api` **ראשונה**, כי צעד 10 תלוי בה.

```powershell
supabase functions deploy hadas-api --project-ref jcwphkuwwuxvjibmvgdh
```
```powershell
supabase functions deploy invoices-ingest --project-ref jcwphkuwwuxvjibmvgdh
```
```powershell
supabase functions deploy payments-ingest --project-ref jcwphkuwwuxvjibmvgdh
```
```powershell
supabase functions deploy backup-run --project-ref jcwphkuwwuxvjibmvgdh
```
✔ כל אחת מסתיימת ב-`Deployed Functions on project jcwphkuwwuxvjibmvgdh: <name>`.
⚠️ לא עוצרים באמצע. אם רק חלק מהפונקציות נפרס, הקוד החדש והישן ירוצו זה לצד זה.

## 9.3 מחיקת שלושת הכלים החד-פעמיים, אם הם קיימים

```powershell
supabase functions list --project-ref jcwphkuwwuxvjibmvgdh
```
מוחקים רק את מה שמופיע ברשימה, אחת-אחת. אם הפקודה שואלת לאישור, עונים `y`.
```powershell
supabase functions delete drive-reconcile --project-ref jcwphkuwwuxvjibmvgdh
```
```powershell
supabase functions delete drive-probe --project-ref jcwphkuwwuxvjibmvgdh
```
```powershell
supabase functions delete drive-migrate --project-ref jcwphkuwwuxvjibmvgdh
```
✔ אחרי זה, הפקודה `supabase functions list --project-ref jcwphkuwwuxvjibmvgdh` לא מציגה אף אחד מהשלושה.

## 9א. לוודא שהפונקציות עלו (לא נוגע בתיבה)

**למה צריך את זה:** `invoices-ingest` מייבאת עכשיו מודול של Node (`node:async_hooks`), לראשונה. אם הייבוא נכשל, הפונקציה כולה לא עולה.

**איך זה בודק:** שולחים לכל פונקציה בקשה **בלי מפתח**.
- **פונקציה שעלתה** עונה `401` (לא מורשה). זו התשובה הנכונה.
- **פונקציה שלא עלתה** עונה `500` או `503`.

הבקשה לא קולטת שום מייל, ולכן לא משנה את צילום ה"אחרי".

מריצים את ארבע השורות, אחת-אחת:
```powershell
try { Invoke-WebRequest -Method Post -Uri "https://jcwphkuwwuxvjibmvgdh.supabase.co/functions/v1/invoices-ingest" -Body "{}" -ContentType "application/json" -UseBasicParsing | Out-Null; "invoices-ingest: 200" } catch { "invoices-ingest: " + $_.Exception.Response.StatusCode.value__ }
```
```powershell
try { Invoke-WebRequest -Method Post -Uri "https://jcwphkuwwuxvjibmvgdh.supabase.co/functions/v1/hadas-api" -Body "{}" -ContentType "application/json" -UseBasicParsing | Out-Null; "hadas-api: 200" } catch { "hadas-api: " + $_.Exception.Response.StatusCode.value__ }
```
```powershell
try { Invoke-WebRequest -Method Post -Uri "https://jcwphkuwwuxvjibmvgdh.supabase.co/functions/v1/payments-ingest" -Body "{}" -ContentType "application/json" -UseBasicParsing | Out-Null; "payments-ingest: 200" } catch { "payments-ingest: " + $_.Exception.Response.StatusCode.value__ }
```
```powershell
try { Invoke-WebRequest -Method Post -Uri "https://jcwphkuwwuxvjibmvgdh.supabase.co/functions/v1/backup-run" -Body "{}" -ContentType "application/json" -UseBasicParsing | Out-Null; "backup-run: 200" } catch { "backup-run: " + $_.Exception.Response.StatusCode.value__ }
```
✔ צפוי `401` בכל הארבע.
✘ `500` או `503` אומרים שהפונקציה לא עלתה. עוצרים ושולחים לי.

**ובלוגים, ליתר ביטחון:**
1. supabase.com ← hadas-system ← **Edge Functions** ← `invoices-ingest` ← **Logs**.
2. לחפש `async_hooks`, `Cannot find module`, `boot` או `worker`. אם מופיעה שגיאה, עוצרים ושולחים לי צילום מסך.
3. אמורות להופיע רק הבקשה ששלחנו עכשיו ותשובת 401 שלה.

**אם פונקציה לא עולה:** **לא** פורסים אותה מחדש מהגרסה הישנה.
- המסד כבר עבר את צעד 8, וקוד ישן מולו הוא בדיוק מה ש-`DEPLOY-PLAN.md` §2 אוסר.
- אין צורך למהר: הקליטה כבויה מצעד 2, ופונקציה שלא עלתה לא מריצה כלום.

עוצרים ושולחים לי את הלוג. מתקנים ופורסים שוב רק אותה.
