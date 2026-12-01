-- ════════════════════════════════════════════════════════════════════════════════
-- Returns: three states, one derivation (owner, 28.11.2026) — DRAFT, not applied
--
-- The screens and the server no longer decide on `returns.status`. They call
-- `returnState` (src/lib/matching.ts + its Deno twin):
--   · a credit on the return (credit_invoice_id, or a supplier_credit_note_number
--     written by the ingest that predates the link) → זוכתה
--   · rejected by hand                                → נדחתה
--   · anything else                                   → ממתינה לזיכוי
--
-- The column stays, as a readable copy of that answer for search and export, and
-- because `נדחתה` is the one state no link can express. This migration makes the
-- stored words agree with the derivation:
--   `נדחה`                                → `נדחתה`
--   any row with a credit on it           → `זוכתה`   (was `אושר` / `הסתיים` / …)
--   everything else (`בטיפול`, `אושר` or
--   `הסתיים` with NO credit, NULL, …)     → `ממתינה לזיכוי`
--
-- Before that, it fills `credit_invoice_id` for legacy rows that carry a credit-
-- note NUMBER but no link, when exactly one negative invoice of the same supplier
-- has that number and no other return holds it — so the link, not the number,
-- is what decides from here on.
--
-- Requires 20261125040000_return_credit_link.sql (credit_invoice_id).
-- Safe to re-run: every statement is idempotent.
-- ════════════════════════════════════════════════════════════════════════════════
-- Review 01.12, finding 7: the old ingest closed a return even when the credit
-- note had NO number ("(no number)" in its log) — but it stored the credit's
-- amount and date. Those are evidence of a credit as good as a number, so they
-- also read as זוכתה; without them those returns would have re-opened as
-- ממתינה לזיכוי and become targets for the next credit note. (A return closed by
-- hand with no credit data at all keeps the 28.11 rule; DEPLOY-SAFETY-NET 0.2
-- counts them before the deploy.)
begin;

-- 1. Adopt the credit invoice for legacy rows that only have its number.
with pairs as (
  select r.id as return_id, i.id as invoice_id
  from public.returns r
  join public.invoices i
    on i.supplier_id = r.supplier_id
   and btrim(coalesce(i.invoice_number, '')) = btrim(r.supplier_credit_note_number)
   and i.total_amount < 0
  where r.credit_invoice_id is null
    and btrim(coalesce(r.supplier_credit_note_number, '')) <> ''
    and not exists (select 1 from public.returns o where o.credit_invoice_id = i.id)
),
-- Unique on BOTH sides: one invoice for the return and one return for the invoice
-- (the unique index on credit_invoice_id would refuse anything else).
unique_pairs as (
  select p.return_id, p.invoice_id
  from pairs p
  where (select count(*) from pairs x where x.return_id  = p.return_id)  = 1
    and (select count(*) from pairs y where y.invoice_id = p.invoice_id) = 1
)
update public.returns r
   set credit_invoice_id = u.invoice_id
  from unique_pairs u
 where r.id = u.return_id;

-- 2. Stored status = the derived state.
update public.returns
   set status = case
     when credit_invoice_id is not null
       or btrim(coalesce(supplier_credit_note_number, '')) <> ''
       or supplier_credit_note_amount is not null
       or supplier_credit_note_date   is not null                then 'זוכתה'
     when btrim(coalesce(status, '')) in ('נדחה', 'נדחתה')        then 'נדחתה'
     else 'ממתינה לזיכוי'
   end
 where status is distinct from case
     when credit_invoice_id is not null
       or btrim(coalesce(supplier_credit_note_number, '')) <> ''
       or supplier_credit_note_amount is not null
       or supplier_credit_note_date   is not null                then 'זוכתה'
     when btrim(coalesce(status, '')) in ('נדחה', 'נדחתה')        then 'נדחתה'
     else 'ממתינה לזיכוי'
   end;

-- 3. A new return starts waiting (the API writes it explicitly too).
alter table public.returns alter column status set default 'ממתינה לזיכוי';

commit;
