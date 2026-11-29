-- ============================================================================
-- FLAG-RETRO-DUPLICATES.sql   —   run by hand in the SQL editor, in two steps.
-- ----------------------------------------------------------------------------
-- Finds invoices that share a supplier and an invoice number with another,
-- non-credit, neither of them flagged — the pairs that went around ingest's own
-- check (three from the 31.5 import). It deletes NOTHING. It flags the LATER row
-- of each pair `is_duplicate = true` and raises one `invoice_duplicate` alert per
-- pair, so each pair appears in חשבוניות → כפילויות for her decision: keep one,
-- or "both are fine".
--
-- Must run BEFORE migration 20261129000000_invoice_number_unique.sql.
-- ============================================================================

-- ── Step 1: LOOK. Read-only. Every unflagged pair, earlier row first. ─────────
select i.supplier_id, s.name as supplier, btrim(i.invoice_number) as invoice_number,
       i.id, i.invoice_date, i.total_amount, i.created_at, i.gmail_label_source
from public.invoices i
left join public.suppliers s on s.id = i.supplier_id
where i.supplier_id is not null
  and btrim(coalesce(i.invoice_number, '')) <> ''
  and coalesce(i.total_amount, 0) >= 0
  and not coalesce(i.is_duplicate, false)
  and (i.supplier_id, btrim(i.invoice_number)) in (
    select supplier_id, btrim(invoice_number) from public.invoices
    where supplier_id is not null and btrim(coalesce(invoice_number, '')) <> ''
      and coalesce(total_amount, 0) >= 0 and not coalesce(is_duplicate, false)
    group by 1, 2 having count(*) > 1)
order by 2, 3, i.created_at;

-- ── Step 2: FLAG. Run only after step 1 shows what you expect. ──────────────
-- with ranked as (
--   select id, supplier_id, btrim(invoice_number) as num, total_amount,
--          first_value(id) over w as keeper_id,
--          row_number()    over w as rn
--   from public.invoices
--   where supplier_id is not null and btrim(coalesce(invoice_number, '')) <> ''
--     and coalesce(total_amount, 0) >= 0 and not coalesce(is_duplicate, false)
--   window w as (partition by supplier_id, btrim(invoice_number) order by created_at, id)
-- ),
-- flagged as (
--   update public.invoices i set is_duplicate = true
--   from ranked r
--   where r.id = i.id and r.rn > 1
--   returning i.id, r.supplier_id, r.num, r.keeper_id
-- )
-- insert into public.alerts (type, title, message, status, payload)
-- select 'invoice_duplicate', 'חשבונית כפולה (בדיקה לאחור)',
--        'נמצאו שתי חשבוניות עם מספר ' || f.num || ' לאותו ספק. הוחלט לסמן את המאוחרת — ' ||
--        'יש להשוות ולהחליט: למחוק אחת, או לאשר ששתיהן תקינות.',
--        'unread',
--        jsonb_build_object('invoiceId', f.id, 'existingInvoiceId', f.keeper_id,
--                           'supplierId', f.supplier_id, 'invoiceNumber', f.num,
--                           'raisedBy', 'retro-duplicates')
-- from flagged f;
