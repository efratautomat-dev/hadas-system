-- One supplier, one invoice number — enforced by the database (owner, 29.11.2026).
--
-- Why: three pairs from the 31.5 import carried the same supplier and the same
-- invoice number and were never flagged. Ingest's own duplicate check only runs
-- on what ingest files; an import, a manual entry or a race goes around it. A
-- partial UNIQUE index cannot be gone around.
--
-- What it does NOT block:
--   • credit notes (total_amount < 0) — a זיכוי legitimately reuses numbers;
--   • rows already flagged is_duplicate — ingest still files a suspected
--     duplicate WITH the flag so the owner can compare the two; the index is what
--     stops one landing WITHOUT it;
--   • rows marked duplicate_ok — her "both are fine" answer in the duplicates
--     dialog. Without that column, answering "both are fine" would clear the flag
--     on two rows with one number and the index would refuse it.
--   • blank numbers — two numberless invoices are not a pair.
--
-- ⚠️ ORDER: run supabase/FLAG-RETRO-DUPLICATES.sql FIRST. If any unflagged pair
-- still exists, `create unique index` fails and names the pair; nothing changes.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

alter table public.invoices
  add column if not exists duplicate_ok boolean not null default false;

comment on column public.invoices.duplicate_ok is
  'Owner confirmed this row is NOT a duplicate of another invoice with the same supplier + number. Exempts it from invoices_supplier_number_unique.';

create unique index if not exists invoices_supplier_number_unique
  on public.invoices (supplier_id, btrim(invoice_number))
  where supplier_id is not null
    and btrim(coalesce(invoice_number, '')) <> ''
    and coalesce(total_amount, 0) >= 0
    and not coalesce(is_duplicate, false)
    and not duplicate_ok;

commit;
