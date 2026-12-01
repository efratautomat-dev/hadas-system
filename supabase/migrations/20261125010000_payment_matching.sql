-- ════════════════════════════════════════════════════════════════════════════════
-- Payment ↔ invoice links, and the pairs she undid (31.10 + 17.11, step ג)
--
-- invoice_payments — "this invoice is paid":
--   · with the payment she picked (payment_id set), or
--   · with a date only (payment_id NULL) — "שולם" without a payment row.
--   matched_by: 'manual' (she chose it) | 'auto' (the weekly job, POST /matching/run).
--   One date-only mark per invoice, and a given payment once per invoice — the
--   unique constraint is NULLS NOT DISTINCT so the date-only mark is unique too.
--   A payment MAY cover several invoices (LinkPaymentDialog), so payment_id alone
--   is not unique.
--
-- invoice_payment_rejects — every payment↔invoice pair she unlinked, whoever made
--   it. The weekly job never makes a rejected pair again (`autoMatchPayments`).
--
-- Both cascade with the invoice and the payment: a link to a row that no longer
-- exists says nothing true.
--
-- Manager-only to read (payments are manager-only, 20260604120000), and NO client
-- writes at all — only hadas-api (service role) writes either table.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.invoice_payments (
  id          uuid        not null default gen_random_uuid(),
  invoice_id  text        not null references public.invoices(id) on delete cascade,
  payment_id  text                 references public.payments(id) on delete cascade,
  paid_date   date        not null,
  matched_by  text        not null default 'manual',
  matched_at  timestamptz not null default now(),
  -- The verified JWT email of whoever marked it; NULL for the weekly job.
  matched_by_email text,
  constraint invoice_payments_pkey primary key (id),
  constraint invoice_payments_matched_by_check check (matched_by in ('manual', 'auto')),
  constraint invoice_payments_pair_key unique nulls not distinct (invoice_id, payment_id)
);

comment on table public.invoice_payments is
  'Invoice paid-marks: with a payment, or date-only (payment_id NULL). '
  'matched_by manual|auto. Written only by hadas-api.';

create index if not exists invoice_payments_payment_idx
  on public.invoice_payments (payment_id) where payment_id is not null;

create table if not exists public.invoice_payment_rejects (
  invoice_id  text        not null references public.invoices(id) on delete cascade,
  payment_id  text        not null references public.payments(id) on delete cascade,
  rejected_at timestamptz not null default now(),
  rejected_by text,
  constraint invoice_payment_rejects_pkey primary key (invoice_id, payment_id)
);

comment on table public.invoice_payment_rejects is
  'Payment↔invoice pairs a person unlinked. The weekly matching job never re-links them.';

alter table public.invoice_payments        enable row level security;
alter table public.invoice_payment_rejects enable row level security;

drop policy if exists "managers read invoice payments" on public.invoice_payments;
create policy "managers read invoice payments" on public.invoice_payments
  for select to authenticated
  using (public.current_user_role() = 'manager');

drop policy if exists "managers read invoice payment rejects" on public.invoice_payment_rejects;
create policy "managers read invoice payment rejects" on public.invoice_payment_rejects
  for select to authenticated
  using (public.current_user_role() = 'manager');

grant select on public.invoice_payments        to authenticated;
grant select on public.invoice_payment_rejects to authenticated;

commit;
