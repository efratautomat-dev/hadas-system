-- ============================================================================
-- FLAG-RETRO-DUPLICATES.sql   —   STEP 1 of 2, read-only. Step 2: FLAG-RETRO-DUPLICATES-STEP2.sql
-- ----------------------------------------------------------------------------
-- Finds invoices that share a supplier and an invoice number with another,
-- non-credit, neither of them flagged — the pairs that went around ingest's own
-- check (three from the 31.5 import). It deletes NOTHING.
--
-- Owner's decision (01.12.2026), by AMOUNT:
--   · SAME amount      → the later row is flagged `is_duplicate = true` (it leaves
--                        the balance — a real double count) + one alert.
--   · DIFFERENT amount → ALERT ONLY. Both keep counting in the balance. The later
--                        row gets `duplicate_ok = true`, which only exempts it
--                        from the one-number-per-supplier index (without it the
--                        migration below refuses to build the index); it is not
--                        a verdict. She decides in the duplicate window.
-- Same-amount pairs appear in חשבוניות → כפילויות; different-amount pairs in the
-- alerts only (neither row is flagged). Either way: keep one, or "both fine".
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
  -- Not pairs already answered (second review, ק9). to_jsonb keeps this
  -- read-only file working before the duplicate_ok column exists.
  and not coalesce((to_jsonb(i) ->> 'duplicate_ok')::boolean, false)
  and (i.supplier_id, btrim(i.invoice_number)) in (
    select x.supplier_id, btrim(x.invoice_number) from public.invoices x
    where x.supplier_id is not null and btrim(coalesce(x.invoice_number, '')) <> ''
      and coalesce(x.total_amount, 0) >= 0 and not coalesce(x.is_duplicate, false)
      and not coalesce((to_jsonb(x) ->> 'duplicate_ok')::boolean, false)
    group by 1, 2 having count(*) > 1)
order by 2, 3, i.created_at;

-- ── Step 2 is in FLAG-RETRO-DUPLICATES-STEP2.sql ─────────────────────────────
-- A separate file on purpose (01.12.2026): running THIS file must never be able
-- to change anything. Look at step 1's rows first, then run step 2.
