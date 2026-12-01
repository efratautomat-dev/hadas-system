-- ============================================================================
-- FLAG-RETRO-DUPLICATES-STEP2.sql   —   ⚠️ THIS ONE ACTS. Step 2 of 2.
-- ----------------------------------------------------------------------------
-- Run only after FLAG-RETRO-DUPLICATES.sql (step 1, read-only) shows the pairs
-- you expect. Rules and reasons: the header of that file. In short —
--   same amount      → the later row is_duplicate (leaves the balance) + alert
--   different amount → alert only; the later row duplicate_ok (index exemption,
--                      still counts in the balance)
-- Must run BEFORE migration 20261129000000_invoice_number_unique.sql.
-- Undo: DEPLOY-PLAN §2 (the alerts carry raisedBy = 'retro-duplicates').
-- ============================================================================

-- ── Step 2: FLAG. Run only after step 1 shows what you expect. ──────────────
-- One transaction. Re-running it finds nothing new (flagged / exempted rows
-- drop out of the candidate set).
begin;

-- The exemption column the index migration adds — added here first, the same
-- way (idempotent), because this runs BEFORE that migration.
alter table public.invoices add column if not exists duplicate_ok boolean not null default false;

with ranked as (
  select id, supplier_id, btrim(invoice_number) as num, total_amount,
         first_value(id)           over w as keeper_id,
         row_number()              over w as rn
  from public.invoices
  where supplier_id is not null and btrim(coalesce(invoice_number, '')) <> ''
    and coalesce(total_amount, 0) >= 0 and not coalesce(is_duplicate, false)
    and not duplicate_ok
  window w as (partition by supplier_id, btrim(invoice_number) order by created_at, id)
),
later as (
  -- "Same amount" = the same as ANY earlier row of the group, not only the
  -- first (A=100, B=200, C=200: C is B's duplicate). A missing amount is never
  -- "the same" as another missing one (second review, ק9).
  select r.*,
         (r.total_amount is not null and exists (
            select 1 from ranked e
             where e.supplier_id = r.supplier_id and e.num = r.num and e.rn < r.rn
               and e.total_amount = r.total_amount)) as same_amount,
         (select e.total_amount from ranked e
           where e.supplier_id = r.supplier_id and e.num = r.num and e.rn = 1) as keeper_amount
  from ranked r where r.rn > 1
),
flagged as (
  update public.invoices i
     set is_duplicate = l.same_amount,
         duplicate_ok = not l.same_amount
  from later l
  where l.id = i.id
  returning i.id, l.supplier_id, l.num, l.keeper_id, l.same_amount, l.total_amount, l.keeper_amount
)
insert into public.alerts (type, title, message, status, payload)
select 'invoice_duplicate',
       case when f.same_amount then 'חשבונית כפולה (בדיקה לאחור)'
            else 'מספר חשבונית כפול, סכום שונה (בדיקה לאחור)' end,
       case when f.same_amount
         then 'נמצאו שתי חשבוניות עם מספר ' || f.num || ' ואותו סכום לאותו ספק. המאוחרת סומנה ככפולה ואינה נספרת ביתרה — ' ||
              'יש להשוות ולהחליט: למחוק אחת, או לאשר ששתיהן תקינות.'
         else 'נמצאו שתי חשבוניות עם מספר ' || f.num || ' לאותו ספק, בסכומים שונים (' ||
              coalesce(f.keeper_amount::text, '—') || ' / ' || coalesce(f.total_amount::text, '—') ||
              '). שתיהן נספרות ביתרה — יש להשוות ולהחליט.' end,
       'unread',
       jsonb_build_object('invoiceId', f.id, 'existingInvoiceId', f.keeper_id,
                          'supplierId', f.supplier_id, 'invoiceNumber', f.num,
                          'sameAmount', f.same_amount, 'raisedBy', 'retro-duplicates')
from flagged f;

commit;

-- Check: how many of each — the same-amount ones are the balance changes the
-- deploy snapshot will show (DEPLOY-PLAN §1, steps 14–15).
-- select payload->>'sameAmount' as same_amount, count(*)
--   from public.alerts where payload->>'raisedBy' = 'retro-duplicates' group by 1;
