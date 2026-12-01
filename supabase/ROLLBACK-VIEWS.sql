-- ============================================================================
-- ROLLBACK-VIEWS.sql   —   ⚠️ ACTS. Only for a FULL rollback (DEPLOY-PLAN §2).
-- ----------------------------------------------------------------------------
-- invoices_v and delivery_notes_v WITHOUT the employee price mask, as they were
-- before 20261106000000 (second review, 01.12, ח6). After a rollback the OLD
-- hadas-api is back, and its setLineItems does not restore hidden prices: an
-- employee's quantity edit through the masked view would save her masked text
-- over the manager's prices. Amount COLUMNS stay masked, as on main.
-- Column lists = 20261201020000 minus the mask (same columns as main's views).
-- ============================================================================
begin;

drop view if exists public.invoices_v;
create view public.invoices_v with (security_barrier = true) as
select
  id, supplier_id, invoice_number, invoice_date, supplier_name,
  case when public.current_user_role() = 'manager' then total_amount      end as total_amount,
  case when public.current_user_role() = 'manager' then amount_before_vat end as amount_before_vat,
  case when public.current_user_role() = 'manager' then vat_amount        end as vat_amount,
  category,
  line_items,
  status, invoice_type, external_link, drive_file_link,
  drive_folder_link, message_link, sender_name, email_sender, received_at,
  ai_confidence, ai_missing_fields, is_duplicate, has_error, error_reason,
  execution_log_url,
  -- The original email body prints the totals. Not an employee's to read.
  case when public.current_user_role() = 'manager' then html_content end as html_content,
  transferred_at, created_at, partial_return,
  gmail_message_id,
  -- A subject can print the total ("חשבונית 1234 על סך 5,000 ₪") — masked like the lines.
  email_subject,
  gmail_label_source, month_folder_link, storage_url,
  awaiting_approval, notes,
  ledger_approved_at, ledger_approved_by,
  (total_amount < 0 or invoice_type = 'זיכוי') as is_credit
from public.invoices
where public.current_user_role() is not null;

grant select on public.invoices_v to anon, authenticated;

drop view if exists public.delivery_notes_v;
create view public.delivery_notes_v with (security_barrier = true) as
select
  id, supplier_id, note_number, date,
  case when public.current_user_role() = 'manager' then amount            end as amount,
  status, invoice_id, created_at, archived_at,
  case when public.current_user_role() = 'manager' then amount_before_vat end as amount_before_vat,
  case when public.current_user_role() = 'manager' then vat_amount        end as vat_amount,
  line_items,
  supplier_name, source_email, received_at, drive_file_link,
  gmail_message_id,
  email_subject,
  message_link, storage_url,
  stage, employee_id, intake_source, paired_note_id, receipt_settled_at,
  is_duplicate, duplicate_of, notes
from public.delivery_notes
where public.current_user_role() is not null;

grant select on public.delivery_notes_v to anon, authenticated;

commit;
