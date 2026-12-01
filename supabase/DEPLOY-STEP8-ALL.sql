-- ============================================================================
-- DEPLOY-STEP8-ALL.sql   —   ⚠️ ACTS. DEPLOY-PLAN §1 step 8, all 22 migrations.
-- ----------------------------------------------------------------------------
-- The 22 files of step 8, in the plan's order, unchanged. Each one runs in its
-- OWN transaction (its begin/commit) — so if one fails, the ones before it are
-- committed and stay, that one leaves nothing half-done, and nothing after it
-- runs. Then: stop, and send the error.
--
-- ⚠️ Contains Hebrew (statuses, alert text, the price-mask regex). Copy it ONLY
-- from the GitHub raw view — a terminal copy reverses Hebrew silently.
--
-- NOT here, on purpose: 20261106000000, 20261201020000, 20261128020000 (step
-- 10, with hadas-api) and 20261201060000 (step 12, after the frontend).
-- ============================================================================

-- ════════════════════════════════════════════════════════════════════════════
-- [01/22] supabase/migrations/20261125000000_record_notes.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ════════════════════════════════════════════════════════════════════════════════
-- record_notes — a note THREAD on one record (05.11 §6, step ג)
--
-- One row = one person's line under one record: the employee's remark on an
-- order, the owner's answer under it. Read by `useRecordNotes` and by the
-- supplier notes panel (`noteSources` key 'thread'), which selects
--   id, supplier_id, record_type, record_id, body, author_name, author_email, created_at
--
-- Written ONLY by hadas-api (`POST /record-notes`):
--   · supplier_id is set by the SERVER from the record itself — never from the body;
--   · author_email / author_name come from the verified JWT — never from the body.
-- There is no client INSERT / UPDATE / DELETE policy, on purpose. A thread line is
-- not edited or deleted in this round; the next word is another line.
--
-- No FK on supplier_id (the ledger_marks / note_handled precedent): merge_suppliers()
-- removes the merged-away card, and an FK would either block the merge or cascade
-- the conversation away with it. record_id is polymorphic (record_type says which
-- table), so it cannot carry an FK either.
--
-- Who reads what:
--   manager  — every thread.
--   employee — every thread too, on every record type (owner, 25.11): payments
--              and statements included. The THREAD is words; what stays hidden
--              is the record's amounts, which are not in this table. The UI names
--              a payment/statement record to her by label only (no link, no figure
--              — `noteSources` refFor / openFor).
-- ════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.record_notes (
  id           uuid        not null default gen_random_uuid(),
  supplier_id  text,
  record_type  text        not null,
  record_id    text        not null,
  body         text        not null,
  author_email text,
  author_name  text,
  created_at   timestamptz not null default now(),
  constraint record_notes_pkey primary key (id),
  constraint record_notes_type_check
    check (record_type in ('invoice', 'delivery_note', 'payment', 'return', 'order', 'statement')),
  -- Same cap the API applies (RECORD_NOTE_MAX = 2000): a note, not a pasted e-mail.
  constraint record_notes_body_check
    check (char_length(btrim(body)) between 1 and 2000)
);

comment on table public.record_notes is
  'Note threads on single records. supplier_id derived server-side from the record; '
  'author from the JWT. Written only by hadas-api.';

create index if not exists record_notes_record_idx
  on public.record_notes (record_type, record_id, created_at);
create index if not exists record_notes_supplier_idx
  on public.record_notes (supplier_id, created_at);

alter table public.record_notes enable row level security;

drop policy if exists "managers read record notes" on public.record_notes;
create policy "managers read record notes" on public.record_notes
  for select to authenticated
  using (public.current_user_role() = 'manager');

drop policy if exists "employees read record notes on their records" on public.record_notes;
drop policy if exists "employees read record notes" on public.record_notes;
create policy "employees read record notes" on public.record_notes
  for select to authenticated
  using (public.current_user_role() = 'employee');

grant select on public.record_notes to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [02/22] supabase/migrations/20261125010000_payment_matching.sql
-- ════════════════════════════════════════════════════════════════════════════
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

-- ════════════════════════════════════════════════════════════════════════════
-- [03/22] supabase/migrations/20261125020000_statement_checks.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ════════════════════════════════════════════════════════════════════════════════
-- statement_checks — the manual "תואם" / "לא תואם" on a supplier (31.10, step ג)
--
-- Append-only history: every press is a row, and `statementState`
-- (src/lib/matching.ts) reads the LATEST per supplier. Her mark holds until a new
-- invoice or payment enters after it. The system never decides a match from the
-- amounts — this table holds a person's judgement and nothing else.
--
-- checked_by comes from the verified JWT. Written only by hadas-api
-- (`PUT /statement-checks`, manager-only). Read by managers only: it is a verdict
-- about the ledger, which is manager-only.
--
-- No FK on supplier_id (ledger_marks precedent — merge_suppliers()).
-- ════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.statement_checks (
  id          uuid        not null default gen_random_uuid(),
  supplier_id text        not null,
  status      text        not null,
  checked_at  timestamptz not null default now(),
  checked_by  text,
  constraint statement_checks_pkey primary key (id),
  constraint statement_checks_status_check check (status in ('match', 'mismatch'))
);

create index if not exists statement_checks_supplier_idx
  on public.statement_checks (supplier_id, checked_at desc);

alter table public.statement_checks enable row level security;

drop policy if exists "managers read statement checks" on public.statement_checks;
create policy "managers read statement checks" on public.statement_checks
  for select to authenticated
  using (public.current_user_role() = 'manager');

grant select on public.statement_checks to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [04/22] supabase/migrations/20261125030000_delivery_link_approval.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ════════════════════════════════════════════════════════════════════════════════
-- delivery_note_invoices — how a link was made, and her approval (05.11 §35, step ג)
--
--   matched_by   'manual' — a person chose the pair (PUT /delivery-notes/:id/link)
--                'auto'   — the matching job (POST /matching/run, invoices-ingest)
--                NULL     — made before this column existed
--   approved_at / approved_by
--                NULL = "סגורה · ממתינה לאישור". A person's own link is approved at
--                once; an automatic one waits for her unless app_settings
--                `dn_match_mode` = 'auto'. approved_by is the JWT email, or
--                'אוטומטי' for the job in absolute mode.
--
-- ⚠️ `useDeliveryLinks` SELECTs these three columns — push this migration BEFORE
--    the frontend, or the link table reads as an error and every delivery shows open.
--
-- Backfill: every link that already exists counts as APPROVED — the same call
-- 20260823000000 made for invoices.ledger_approved_at. Without it, every delivery
-- ever linked turns "ממתינה לאישור" the day this ships, and the list that exists to
-- show what needs her is buried under years of settled history.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

alter table public.delivery_note_invoices
  add column if not exists matched_by  text,
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by text;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'delivery_note_invoices_matched_by_check') then
    alter table public.delivery_note_invoices drop constraint delivery_note_invoices_matched_by_check;
  end if;
  alter table public.delivery_note_invoices
    add constraint delivery_note_invoices_matched_by_check
    check (matched_by is null or matched_by in ('manual', 'auto'));
end $$;

update public.delivery_note_invoices
   set approved_at = coalesce(created_at, now()),
       approved_by = 'migration:20261125030000'
 where approved_at is null;

-- "Waiting for her" is the read the lists make.
create index if not exists delivery_note_invoices_pending_idx
  on public.delivery_note_invoices (delivery_note_id) where approved_at is null;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [05/22] supabase/migrations/20261125040000_return_credit_link.sql
-- ════════════════════════════════════════════════════════════════════════════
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

-- ════════════════════════════════════════════════════════════════════════════
-- [06/22] supabase/migrations/20261125050000_orders_carried_by.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ════════════════════════════════════════════════════════════════════════════════
-- orders.carried_by — which supplier order a customer's item rides on (step ג)
--
-- When the manager opens an order and ticks the waiting customer orders of that
-- supplier (`joined_order_ids`), each ticked customer order becomes
-- `customer_ordered` AND points at the order carrying it. It then stops showing as
-- an order of its own and ARRIVES with the carrying one (markOrderArrived, and the
-- counter adopting the order's row in POST /delivery-notes).
--
-- No money; read by everyone through "allowed users read orders" (20260823000000).
-- ON DELETE SET NULL: a carrying order that is removed leaves its riders standing
-- on their own again rather than pointing at nothing.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

alter table public.orders
  add column if not exists carried_by text references public.orders(id) on delete set null;

comment on column public.orders.carried_by is
  'The supplier order this customer order rides on. Set by POST /orders (joined_order_ids); '
  'the rider arrives with it.';

create index if not exists orders_carried_by_idx
  on public.orders (carried_by) where carried_by is not null;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [07/22] supabase/migrations/20261125060000_employee_reads_notes.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ════════════════════════════════════════════════════════════════════════════════
-- Employees read supplier notes; orders stay readable to them (step ג)
--
-- 1. supplier_notes. 20260819000000 made the table manager-only (FOR ALL), so on
--    the employee's supplier card the "הערה על הספק" silently came back empty —
--    the RLS denial looks exactly like "no notes". The employee screens now show
--    the supplier's notes, so she gets SELECT. Writing stays as it was: managers,
--    and hadas-api (POST /supplier-notes is not in employeeMayAccess).
--
-- 2. orders(id, customer_name). The notes panel's thread source reads these two
--    columns to know whether a thread on an order belongs on the customers' tab.
--    20260823000000 already lets every allowed user read orders; this re-asserts
--    that policy by name so the read cannot be lost to a later hand edit. Orders
--    carry no money, so there is no column to mask.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

drop policy if exists "employees read supplier notes" on public.supplier_notes;
create policy "employees read supplier notes" on public.supplier_notes
  for select to authenticated
  using (public.current_user_role() = 'employee');

alter table public.orders enable row level security;
drop policy if exists "allowed users read orders" on public.orders;
create policy "allowed users read orders" on public.orders
  for select to authenticated
  using (public.current_user_role() is not null);
grant select on public.orders to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [08/22] supabase/migrations/20261128000000_payment_no_status.sql
-- ════════════════════════════════════════════════════════════════════════════
-- DRAFT (not applied). Owner's decision 28.11.2026: a payment has NO status but
-- "בוטל". Paid = the payment order was given, even before the value date.
-- Email-ingested payments used to be written 'pending' and stayed so forever,
-- which the home screen read as "overdue". Everything not cancelled is 'paid'.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

update public.payments
   set status = 'paid'
 where status is distinct from 'cancelled';

alter table public.payments alter column status set default 'paid';

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [09/22] supabase/migrations/20261128010000_orders_no_partial_unarrive.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ═══ Supplier orders: no partial arrival (owner, 28.11.2026) ══════════════════
--
-- DRAFT — not applied. Part of the 28.11 status cleanup (spec/STATUS.md).
--
-- "הגיעה חלקית" is gone: an order arrived or it did not, and what was missing is
-- written on the order's note. `order_partial` rows (the arrived half of an old
-- split) are arrived orders, so they become `order_arrived` with their date kept.
-- The check constraint then stops the value from coming back.
--
-- "ביטול הגעה" (PUT /orders/:id/unarrive) needs no column: it returns the row to
-- `order_waiting` and clears `arrived_at`.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

update public.orders set status = 'order_arrived' where status = 'order_partial';

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'orders_status_check') then
    alter table public.orders drop constraint orders_status_check;
  end if;
  alter table public.orders
    add constraint orders_status_check
    check (status in ('order_waiting', 'order_arrived'));
end $$;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [10/22] supabase/migrations/20261128030000_statement_manual_check_only.sql
-- ════════════════════════════════════════════════════════════════════════════
-- DRAFT (not applied). Owner's decision 28.11.2026: a vendor statement (כרטסת)
-- is checked BY HAND only. The automatic comparison against our ledger and its
-- `statement_mismatch` alert are gone (invoices-ingest, hadas-api reconcile).
-- Her check lives in `statement_checks`; the stored `vendor_statements.status`
-- verdicts ('matched' / 'mismatch') are read by nothing any more.

-- 1. Open automatic-gap alerts would otherwise sit in the queue for ever,
--    pointing at a comparison the system no longer makes.
-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

update public.alerts
   set status = 'resolved', resolved_at = now()
 where type = 'statement_mismatch'
   and status is distinct from 'resolved';

-- 2. The old automatic verdicts → the one state ingest now files ("חדש" on screen).
--    vendor_balance, month, our_balance and diff are kept as they are.
update public.vendor_statements
   set status = 'needs_review'
 where status in ('matched', 'mismatch');

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [11/22] supabase/migrations/20261128100700_return_three_states.sql
-- ════════════════════════════════════════════════════════════════════════════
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

-- ════════════════════════════════════════════════════════════════════════════
-- [12/22] supabase/migrations/20261129000000_invoice_number_unique.sql
-- ════════════════════════════════════════════════════════════════════════════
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

-- ════════════════════════════════════════════════════════════════════════════
-- [13/22] supabase/migrations/20261129010000_deletion_log.sql
-- ════════════════════════════════════════════════════════════════════════════
-- Who deleted what, and when (owner, 29.11.2026).
--
-- Deleting an invoice removed the row, trashed its Drive file, removed its
-- Storage copy and its alerts — and left no trace anywhere that it had ever
-- existed. A balance that changed overnight could not be explained.
--
-- One row per deletion, written by hadas-api after the delete succeeds:
-- the caller's verified email (or 'cron' for the machine key), the record id,
-- a one-line Hebrew summary, and the row as it was, whole, in `snapshot` — so
-- what was deleted can be read back, and if need be re-entered.
--
-- Service-role only (RLS on, no policies): written by the API, read in the SQL
-- editor or from the backup. Kept forever: deletions are rare and this is the
-- record of them.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

create table if not exists public.deletion_log (
  id          bigint generated always as identity primary key,
  deleted_at  timestamptz not null default now(),
  deleted_by  text        not null,
  table_name  text        not null,
  record_id   text        not null,
  summary     text,
  snapshot    jsonb
);

create index if not exists deletion_log_deleted_at_idx on public.deletion_log (deleted_at desc);

alter table public.deletion_log enable row level security;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [14/22] supabase/migrations/20261129020000_storage_backup_files.sql
-- ════════════════════════════════════════════════════════════════════════════
-- The index of the Storage-only files the backup has copied to Drive
-- (backup-run, backupStorageOnlyFiles). One row per object copied, so a daily
-- run copies only what is new. `source_version` is the object's updated_at for
-- the branding bucket, where the logo is overwritten in place; null elsewhere,
-- where a path never changes content.
--
-- Service-role only, like every other backup table.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

create table if not exists public.storage_backup_files (
  bucket          text        not null,
  path            text        not null,
  source_version  text,
  drive_file_id   text        not null,
  bytes           bigint,
  backed_up_at    timestamptz not null default now(),
  primary key (bucket, path)
);

alter table public.storage_backup_files enable row level security;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [15/22] supabase/migrations/20261129030000_backup_runs_pruned.sql
-- ════════════════════════════════════════════════════════════════════════════
-- Backup retention (backup-run, pruneOldBackups): a run whose Drive folder was
-- moved to the bin is stamped here, so it is never trashed twice and the
-- Settings panel can tell a pruned backup from a live one.
-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

alter table public.backup_runs add column if not exists pruned_at timestamptz;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [16/22] supabase/migrations/20261129040000_job_health.sql
-- ════════════════════════════════════════════════════════════════════════════
-- One row per scheduled job: when it last succeeded, how many times in a row it
-- has failed since, and the last error. Written by every run through
-- supabase/functions/_shared/job-health.ts; read by the hourly job-health-watch
-- (supabase/SCHEDULE-LOG-RETENTION.sql) to raise `job_stale` when a job stops.
--
-- Why it exists: pg_cron records a run as succeeded once net.http_post has
-- QUEUED the request, so a function answering 500 every five minutes looked
-- healthy everywhere. Service-role only.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

create table if not exists public.job_health (
  job                  text        primary key,
  last_ok_at           timestamptz,
  last_fail_at         timestamptz,
  consecutive_failures integer     not null default 0,
  last_error           text
);

alter table public.job_health enable row level security;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [17/22] supabase/migrations/20261201000000_merge_suppliers_complete.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ============================================================================
-- merge_suppliers — every supplier-keyed table, and a clashing number flagged
-- (review 01.12, finding 10 — and what reading the function turned up)
-- ----------------------------------------------------------------------------
-- 1. invoices_supplier_number_unique (20261129000000) made a merge of two cards
--    that hold the same invoice number fail with 23505 — exactly the common case
--    for a duplicate card. The removed card's clashing invoice is now marked
--    is_duplicate (excluded from the balance, never hidden) with one
--    `invoice_duplicate` alert per pair, and the merge goes through. She decides
--    in the duplicate window, as for every other duplicate.
-- 2. The function predates seven tables that hold supplier_id. It re-pointed
--    none of them, and deleted the card at the end — so
--      supplier_notes, ledger_resets, note_handled  were DELETED (on delete cascade),
--      orders                                        made the merge FAIL (FK, no cascade),
--      ledger_marks, record_notes, statement_checks  were left on a card that no
--                                                    longer exists (no FK, on purpose).
--    All seven are re-pointed now. ledger_marks' key is (supplier_id, row_id):
--    a mark present on both cards keeps the kept card's.
-- 3. (Second review, 01.12.) A removed card with an opening balance, a payment
--    arrangement or a ledger reset is REFUSED with the reason — each changes the
--    kept card's balance with no right answer to pick. Same-number pairs follow
--    the owner's amount rule; one email filed under both cards is refused in
--    words. EXECUTE is revoked from anon/authenticated by name.
-- Same signature, same grants — hadas-api calls it unchanged.
-- ============================================================================
begin;

create or replace function public.merge_suppliers(p_from text, p_into text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from        suppliers%rowtype;
  v_into        suppliers%rowtype;
  c_invoices    int;
  c_payments    int;
  c_returns     int;
  c_delivery    int;
  c_statements  int;
  c_categories  int;
  c_dups        int := 0;
  c_diff        int := 0;
  v_block       text[] := '{}';
  r             record;
begin
  if p_from is null or p_into is null or p_from = p_into then
    raise exception 'merge_suppliers: from/into must be distinct and non-null';
  end if;

  select * into v_from from suppliers where id = p_from for update;
  if not found then raise exception 'merge_suppliers: source supplier % not found', p_from; end if;
  select * into v_into from suppliers where id = p_into for update;
  if not found then raise exception 'merge_suppliers: target supplier % not found', p_into; end if;

  -- ── What a merge must not do quietly (second review, 01.12, ח4) ──────────
  -- These live on the removed card and change the KEPT card's balance when
  -- merged: an opening balance and a payment arrangement are deleted with the
  -- card; a ledger reset moved across would zero the kept card's history up to
  -- its date. None has a right answer the database can pick — refuse, and say
  -- which, so she settles it on the card first.
  if coalesce(v_from.opening_balance, 0) <> 0 then
    v_block := v_block || ('יתרת פתיחה ' || v_from.opening_balance::text);
  end if;
  if coalesce(v_from.payment_arrangement, false) then
    v_block := v_block || 'בהסדר תשלום'::text;
  end if;
  if exists (select 1 from ledger_resets where supplier_id = p_from) then
    v_block := v_block || 'איפוס כרטסת'::text;
  end if;
  if array_length(v_block, 1) > 0 then
    raise exception 'MERGE_BLOCKED: לכרטיס "%" יש %. יש לטפל בזה בכרטיס עצמו לפני המיזוג.',
      v_from.name, array_to_string(v_block, ', ');
  end if;
  -- One email filed under both cards with one number would collide on
  -- invoices_msg_invnum_supplier_uidx (ק6) — refuse in words, not with 23505.
  if exists (
    select 1 from invoices f join invoices k
      on k.supplier_id = p_into and k.gmail_message_id = f.gmail_message_id and k.invoice_number = f.invoice_number
     where f.supplier_id = p_from and f.gmail_message_id is not null and coalesce(f.invoice_number, '') <> ''
  ) then
    raise exception 'MERGE_BLOCKED: אותה חשבונית מאותו מייל שמורה בשני הכרטיסים. יש למחוק את אחת מהן לפני המיזוג.';
  end if;

  select count(*) into c_invoices   from invoices          where supplier_id = p_from;
  select count(*) into c_payments   from payments          where supplier_id = p_from;
  select count(*) into c_returns    from returns           where supplier_id = p_from;
  select count(*) into c_delivery   from delivery_notes    where supplier_id = p_from;
  select count(*) into c_statements from vendor_statements where supplier_id = p_from;

  update invoices       set supplier_name = v_into.name where supplier_id = p_from;
  update delivery_notes set supplier_name = v_into.name where supplier_id = p_from;

  delete from supplier_categories sc
   where sc.supplier_id = p_from
     and exists (select 1 from supplier_categories x where x.supplier_id = p_into and x.category = sc.category);
  update supplier_categories set supplier_id = p_into where supplier_id = p_from;
  get diagnostics c_categories = row_count;

  -- A number both cards hold (second review, ח3 — the owner's rule of 01.12,
  -- as in FLAG-RETRO-DUPLICATES-STEP2): the SAME amount as a kept-card invoice
  -- with that number → the moved copy is the duplicate (leaves the balance);
  -- a DIFFERENT amount → alert only, both keep counting; the moved row is
  -- exempted from the index (duplicate_ok). A kept-card row already marked
  -- duplicate_ok still counts as a match (ק7 — no third unflagged copy).
  for r in
    select f.id as dup_id, btrim(f.invoice_number) as num, f.total_amount as amount,
           (select k.id from invoices k
             where k.supplier_id = p_into and btrim(k.invoice_number) = btrim(f.invoice_number)
               and coalesce(k.total_amount, 0) >= 0 and not coalesce(k.is_duplicate, false)
             order by (k.total_amount is not distinct from f.total_amount and f.total_amount is not null) desc, k.created_at
             limit 1) as keeper_id,
           exists (select 1 from invoices k
             where k.supplier_id = p_into and btrim(k.invoice_number) = btrim(f.invoice_number)
               and not coalesce(k.is_duplicate, false)
               and f.total_amount is not null and k.total_amount = f.total_amount) as same_amount
      from invoices f
     where f.supplier_id = p_from
       and btrim(coalesce(f.invoice_number, '')) <> ''
       and coalesce(f.total_amount, 0) >= 0 and not coalesce(f.is_duplicate, false) and not f.duplicate_ok
       and exists (select 1 from invoices k
                    where k.supplier_id = p_into and btrim(k.invoice_number) = btrim(f.invoice_number)
                      and coalesce(k.total_amount, 0) >= 0 and not coalesce(k.is_duplicate, false))
  loop
    update invoices set is_duplicate = r.same_amount, duplicate_ok = not r.same_amount where id = r.dup_id;
    insert into alerts (type, title, message, status, payload)
    values ('invoice_duplicate',
            case when r.same_amount then 'חשבונית כפולה (מיזוג ספקים)' else 'מספר חשבונית כפול, סכום שונה (מיזוג ספקים)' end,
            'במיזוג "' || v_from.name || '" אל "' || v_into.name || '" נמצאו שתי חשבוניות עם מספר ' || r.num ||
            case when r.same_amount
              then ' ואותו סכום. זו של הכרטיס שהוסר סומנה ככפולה ואינה נספרת ביתרה — יש להשוות ולהחליט.'
              else ' בסכומים שונים. שתיהן נספרות ביתרה — יש להשוות ולהחליט.' end,
            'unread',
            jsonb_build_object('invoiceId', r.dup_id, 'existingInvoiceId', r.keeper_id,
                               'supplierId', p_into, 'invoiceNumber', r.num,
                               'sameAmount', r.same_amount, 'raisedBy', 'merge_suppliers'));
    if r.same_amount then c_dups := c_dups + 1; else c_diff := c_diff + 1; end if;
  end loop;

  update invoices          set supplier_id = p_into where supplier_id = p_from;
  update payments          set supplier_id = p_into where supplier_id = p_from;
  update returns           set supplier_id = p_into where supplier_id = p_from;
  update delivery_notes    set supplier_id = p_into where supplier_id = p_from;
  update vendor_statements set supplier_id = p_into where supplier_id = p_from;
  -- The seven the function did not know.
  update orders            set supplier_id = p_into where supplier_id = p_from;
  update supplier_notes    set supplier_id = p_into where supplier_id = p_from;
  update ledger_resets     set supplier_id = p_into where supplier_id = p_from;
  update note_handled      set supplier_id = p_into where supplier_id = p_from;
  update record_notes      set supplier_id = p_into where supplier_id = p_from;
  update statement_checks  set supplier_id = p_into where supplier_id = p_from;
  delete from ledger_marks m
   where m.supplier_id = p_from
     and exists (select 1 from ledger_marks x where x.supplier_id = p_into and x.row_id = m.row_id);
  update ledger_marks      set supplier_id = p_into where supplier_id = p_from;

  update suppliers
     set alt_names = (
       select array_agg(distinct n)
         from unnest(coalesce(v_into.alt_names, '{}'::text[]) || array[v_from.name] || coalesce(v_from.alt_names, '{}'::text[])) as n
        where n is not null and btrim(n) <> '' and n <> v_into.name)
   where id = p_into;

  if nullif(btrim(coalesce(v_into.hp, '')), '') is null
     and nullif(btrim(coalesce(v_from.hp, '')), '') is not null then
    update suppliers set hp = v_from.hp where id = p_into;
  end if;

  delete from suppliers where id = p_from;

  return jsonb_build_object(
    'invoices',            c_invoices,
    'payments',            c_payments,
    'returns',             c_returns,
    'delivery_notes',      c_delivery,
    'vendor_statements',   c_statements,
    'supplier_categories', c_categories,
    'duplicates_flagged',  c_dups,
    'same_number_other_amount', c_diff
  );
end;
$$;

-- From anon and authenticated BY NAME too (second review, 01.12): Supabase
-- grants both by default privileges, and a revoke from PUBLIC leaves them.
revoke all     on function public.merge_suppliers(text, text) from public, anon, authenticated;
grant  execute on function public.merge_suppliers(text, text) to service_role;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [18/22] supabase/migrations/20261201005000_mask_prices_function.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ============================================================================
-- mask_prices(text) — the employee price mask, as one function
-- ----------------------------------------------------------------------------
-- Its own migration (second review, 01.12) because two later ones use it:
-- 20261201010000 (returns_v, created early — DEPLOY-PLAN step 8) and
-- 20261201020000 (invoices_v / delivery_notes_v, step 10, with hadas-api).
--
-- The SAME pattern as PRICE_TOKEN in src/lib/lineItemsFormat.ts and its Deno
-- twin: restoreStoredPrices (hadas-api setLineItems) must recognise exactly what
-- the views hide, or an employee's quantity edit would drop prices she could not
-- see. Change one, change all three.
--
-- Not security definer: it only rewrites the text it is given.
-- ============================================================================
begin;

create or replace function public.mask_prices(t text)
returns text
language sql
immutable
as $$
  select regexp_replace(t, '[ \t]*[·|]?[ \t]*(-[ \t]*)?₪[ \t]*-?[ \t]*[0-9.,]*[0-9][0-9.,]*|[ \t]*[·|]?[ \t]*-?[0-9.,]*[0-9][0-9.,]*[ \t]*(₪|ש["״'']?ח(?![֐-׿]))|[ \t]*[×*@][ \t]*-?[0-9][0-9.,]*|[ \t]+[xX][ \t]+[0-9][0-9.,]*|[ \t]*(?<![0-9.,])[0-9]+[.,][0-9]{2}(?![0-9.,])', '', 'g')
$$;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [19/22] supabase/migrations/20261201010000_employee_returns_mask.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ============================================================================
-- returns_v — employees see no amounts on returns either (review 01.12, finding 12)
-- ----------------------------------------------------------------------------
-- The owner's rule (01.12.2026): employees do not see amounts. It is enforced in
-- the DATABASE, not only in the screens.
--
-- `returns` was readable by every allowed user (20260604120000), with no masking
-- view. On main a credit note's amount reached it only when it matched an open
-- return; since 25.11 every credit note with no return OPENS one — so the
-- amount of every credit invoice sat in a table any employee could read with her
-- own JWT (`GET /rest/v1/returns?select=amount,supplier_credit_note_amount`),
-- and join to the invoice through credit_invoice_id: the figures invoices_v hides.
--
-- Same shape as invoices_v / delivery_notes_v (20260708000000, 20261106000000):
-- a security-barrier view that nulls the money columns unless the caller is a
-- manager, and the base table closed to anon/authenticated. Every write goes
-- through hadas-api / invoices-ingest on the service role, which bypasses both.
-- The frontend reads `returns_v` (useReturns, useLedgerExtras, noteSources).
-- ============================================================================
begin;

drop view if exists public.returns_v;
create view public.returns_v with (security_barrier = true) as
select
  id, supplier_id,
  case when public.current_user_role() = 'manager' then amount                      end as amount,
  reason, invoice_id, date, status, created_by, created_at, detail, employee_id,
  drive_file_link, gmail_message_id,
  case when public.current_user_role() = 'manager' then email_subject else public.mask_prices(email_subject) end as email_subject,
  message_link, email_sender, storage_url,
  supplier_credit_note_number, supplier_credit_note_date,
  case when public.current_user_role() = 'manager' then supplier_credit_note_amount end as supplier_credit_note_amount,
  credit_invoice_id, matched_by, opened_by_credit
from public.returns
where public.current_user_role() is not null;

grant select on public.returns_v to anon, authenticated;
-- The base table is closed by 20261201060000, AFTER the new frontend (which
-- reads this view) is live — DEPLOY-PLAN step 12 (second review, small 13).

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [20/22] supabase/migrations/20261201030000_revoke_backup_inventory.sql
-- ════════════════════════════════════════════════════════════════════════════
begin;   -- (wrapped here: this file has no transaction of its own)
-- backup_table_inventory() — service role only (review 01.12, small 12)
--
-- 20261007000000 revoked it from PUBLIC, but Supabase grants EXECUTE on new
-- functions to anon and authenticated by default privileges, by name — a revoke
-- from PUBLIC does not touch those. It lists every table and its row count:
-- nothing an employee (or the anon key) needs.
revoke execute on function public.backup_table_inventory() from public, anon, authenticated;
commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [21/22] supabase/migrations/20261201040000_grants_and_system_logs.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ============================================================================
-- Function grants, and system_logs for the manager only (second review, 01.12)
-- ----------------------------------------------------------------------------
-- 1. Supabase grants EXECUTE on every new function in `public` to anon and
--    authenticated BY NAME (default privileges). `revoke … from public` does not
--    touch those grants. A SECURITY DEFINER function runs as its owner, so an
--    open one is a door around RLS:
--      merge_suppliers        — re-points a supplier's rows and DELETES a card.
--                               Closed in production today (checked 01.12); the
--                               migration that re-creates it closes it again.
--      backup_table_inventory — every table and its row count (20261201030000).
--      get_my_role            — production-only (not in the migrations); the
--                               caller's role. Authenticated users need it; the
--                               anonymous key does not.
--    current_user_role() stays open: every RLS policy and *_v view calls it.
-- 2. system_logs: no migration ever enabled RLS on it, and its context carries
--    amounts. Manager read only; every write is the service role's (functions).
-- ============================================================================
begin;

revoke execute on function public.merge_suppliers(text, text) from public, anon, authenticated;
revoke execute on function public.backup_table_inventory()     from public, anon, authenticated;
do $$
begin
  -- get_my_role exists only where it was created by hand; any signature.
  perform 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_my_role';
  if found then
    execute (
      -- From PUBLIC too: Postgres grants EXECUTE to PUBLIC by default, and anon
      -- inherits it — a revoke from anon alone leaves it callable (checked on a
      -- scratch Postgres, 01.12). Authenticated keeps it, by name.
      select string_agg(format('revoke execute on function %1$s from public, anon; grant execute on function %1$s to authenticated, service_role', p.oid::regprocedure), '; ')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'get_my_role');
  end if;
end $$;

alter table public.system_logs enable row level security;
drop policy if exists "managers read system logs" on public.system_logs;
create policy "managers read system logs" on public.system_logs
  for select to authenticated
  using (public.current_user_role() = 'manager');
revoke all on public.system_logs from anon;
revoke insert, update, delete, truncate on public.system_logs from authenticated;
grant select on public.system_logs to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- [22/22] supabase/migrations/20261201070000_ingest_failures_first_failed.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ingest_failures.first_failed_at — when an email FIRST failed (second review, 01.12, ק1)
--
-- invoices-ingest stops treating an upstream outage as "not this email's fault"
-- once it has lasted a day. That day was measured from the email's arrival, so
-- an old email re-queued during an Anthropic outage was parked within minutes —
-- exactly the case the exemption exists for. Measured from the first failure now.
-- Existing rows get now(): their clock starts at the deploy, the safe side.
begin;
alter table public.ingest_failures
  add column if not exists first_failed_at timestamptz not null default now();
commit;

select 'step 8 done' as result;
