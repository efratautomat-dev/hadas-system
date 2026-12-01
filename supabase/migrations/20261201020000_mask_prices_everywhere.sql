-- ============================================================================
-- mask_prices(text) — one price mask for every employee view (review 01.12, small 6)
-- ----------------------------------------------------------------------------
-- 20261106000000 masked only figures beside ₪ / ש"ח. A price written without a
-- currency sign — "10 × 4.90", "2 x 12.50", a bare "12.50" in handwriting or an
-- old row — reached the employee. The pattern now also takes a figure after
-- × / * / @ or a spaced x, and any number with exactly two decimals.
--
-- The SAME pattern as PRICE_TOKEN in src/lib/lineItemsFormat.ts and its Deno
-- twin: restoreStoredPrices (hadas-api setLineItems) must recognise exactly what
-- the view hid, or an employee's quantity edit would drop the prices she could
-- not see. Change one, change all three.
--
-- The two views are re-created from 20261106000000 unchanged except for the
-- mask, inside one transaction (that migration had none — review small 11).
-- Second review (01.12): email_subject is masked too, and the JSON form drops
-- more price-like keys. Known limits, accepted: a price with ONE decimal and no
-- sign ("4.9") or a bare integer is not masked (quantities look the same); a
-- quantity with two decimals ("1.25 ק\"ג") is hidden from employees.
-- Deploy hadas-api WITH this migration (DEPLOY-PLAN §1).
-- ============================================================================
begin;

-- mask_prices() itself: 20261201005000_mask_prices_function.sql (needed earlier, by returns_v).

drop view if exists public.invoices_v;
create view public.invoices_v with (security_barrier = true) as
select
  id, supplier_id, invoice_number, invoice_date, supplier_name,
  case when public.current_user_role() = 'manager' then total_amount      end as total_amount,
  case when public.current_user_role() = 'manager' then amount_before_vat end as amount_before_vat,
  case when public.current_user_role() = 'manager' then vat_amount        end as vat_amount,
  category,
  case when public.current_user_role() = 'manager' then line_items
       else public.mask_prices(line_items)
  end as line_items,
  status, invoice_type, external_link, drive_file_link,
  drive_folder_link, message_link, sender_name, email_sender, received_at,
  ai_confidence, ai_missing_fields, is_duplicate, has_error, error_reason,
  execution_log_url,
  -- The original email body prints the totals. Not an employee's to read.
  case when public.current_user_role() = 'manager' then html_content end as html_content,
  transferred_at, created_at, partial_return,
  gmail_message_id,
  -- A subject can print the total ("חשבונית 1234 על סך 5,000 ₪") — masked like the lines.
  case when public.current_user_role() = 'manager' then email_subject else public.mask_prices(email_subject) end as email_subject,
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
  case
    when public.current_user_role() = 'manager' then line_items
    when jsonb_typeof(line_items) = 'string' then
      to_jsonb(public.mask_prices(line_items #>> '{}'))
    when jsonb_typeof(line_items) = 'array' then
      (select coalesce(jsonb_agg(
                case when jsonb_typeof(e) = 'string'
                     then to_jsonb(public.mask_prices(e #>> '{}'))
                     else e - 'price' - 'unit_price' - 'total' - 'amount'
                            - 'line_total' - 'sum' - 'price_per_unit' - 'unit_cost' - 'cost' - 'total_price' end), '[]'::jsonb)
         from jsonb_array_elements(line_items) e)
    else null
  end as line_items,
  supplier_name, source_email, received_at, drive_file_link,
  gmail_message_id,
  case when public.current_user_role() = 'manager' then email_subject else public.mask_prices(email_subject) end as email_subject,
  message_link, storage_url,
  stage, employee_id, intake_source, paired_note_id, receipt_settled_at,
  is_duplicate, duplicate_of, notes
from public.delivery_notes
where public.current_user_role() is not null;

grant select on public.delivery_notes_v to anon, authenticated;

commit;
