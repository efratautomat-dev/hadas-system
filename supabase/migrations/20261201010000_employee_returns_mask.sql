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
