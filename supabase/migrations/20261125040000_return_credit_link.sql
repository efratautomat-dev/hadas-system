-- ════════════════════════════════════════════════════════════════════════════════
-- returns ↔ the credit note that closed it (31.10, step ג)
--
-- A credit note is a negative invoice AND a returns row. The link:
--   credit_invoice_id — the negative invoice. One return per credit note (unique).
--   matched_by        — 'auto' (the matching job found exactly one open return with
--                       the same supplier and amount) | 'manual' (she attached it,
--                       PUT /returns/:id/credit).
--   opened_by_credit  — the return was CREATED by a credit note that found no open
--                       return to close.
-- Returns are documentation only; none of this touches a balance or VAT.
--
-- Read through the existing "allowed users read returns" policy (20260604120000):
-- none of the three columns is a figure. Written only by hadas-api.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

alter table public.returns
  add column if not exists credit_invoice_id text references public.invoices(id) on delete set null,
  add column if not exists matched_by        text,
  add column if not exists opened_by_credit  boolean not null default false;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'returns_matched_by_check') then
    alter table public.returns drop constraint returns_matched_by_check;
  end if;
  alter table public.returns
    add constraint returns_matched_by_check
    check (matched_by is null or matched_by in ('manual', 'auto'));
end $$;

-- One credit note closes one return. Also what keeps two overlapping runs of the
-- matching job from opening the same return twice.
create unique index if not exists returns_credit_invoice_key
  on public.returns (credit_invoice_id) where credit_invoice_id is not null;

commit;
