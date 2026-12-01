-- ════════════════════════════════════════════════════════════════════════════
-- Employee line-items mask + credit sign (05.11 round, step ג) — DRAFT, NOT APPLIED
-- ════════════════════════════════════════════════════════════════════════════
--
-- 1. PRICES INSIDE THE ITEM TEXT.
--    20260708000000 masked the amount COLUMNS for a non-manager, but the item
--    list carries the unit price inline — `עגבניות — 12 · ₪4.90` — in
--    `invoices.line_items` (text) and `delivery_notes.line_items` (jsonb, holding
--    the same string). So an employee reading `invoices_v` / `delivery_notes_v`
--    still reads every price. The owner's rule (05.11): an employee never sees or
--    types a price. The views strip EVERY money figure from every line for a
--    non-manager — `₪4.90`, `4.90 ₪`, `12 ש״ח`, anywhere on the line, not only the
--    trailing one — the same expression as `PRICE_TOKEN` / `stripPrices` on screen
--    (src/lib/lineItemsFormat.ts). Change one, change the other.
--
-- 2. `is_credit`.
--    The supplier card files a credit note under "זיכויים וחזרות" by its sign, and
--    an employee's amount is NULL. Without a flag the same document sits on a
--    different tab for her than for the owner. A sign is not a figure.
--
-- ⚠️ The hadas-api routes `PUT /invoices/:id/line-items` and
--    `PUT /delivery-notes/:id/line-items` are employee-allowed. Once this view is
--    live, the text an employee saves has NO prices in it — the handler MUST put
--    the stored prices back (match by line: item + sku) for a non-manager, or the
--    owner's prices are erased by the employee's correction of a quantity.
--    ✓ DONE (step ג, 25.11.2026): `setLineItems` in hadas-api re-reads the stored
--    text for a non-manager, drops any price she sent, and puts each stored price
--    back on its line (item + sku only — a renamed or added line gets NO price;
--    `restoreStoredPrices` in _shared/lineItemsFormat.ts). Deploy hadas-api
--    BEFORE or WITH this migration.
--
-- Column lists are copied from the LATEST definitions — invoices_v from
-- 20260823000000_goods_pipeline, delivery_notes_v from
-- 20260914010000_delivery_notes_and_handled. Re-check both before applying: a
-- column added to either table since then must be followed into the view here.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

drop view if exists public.invoices_v;
create view public.invoices_v with (security_barrier = true) as
select
  id, supplier_id, invoice_number, invoice_date, supplier_name,
  case when public.current_user_role() = 'manager' then total_amount      end as total_amount,
  case when public.current_user_role() = 'manager' then amount_before_vat end as amount_before_vat,
  case when public.current_user_role() = 'manager' then vat_amount        end as vat_amount,
  category,
  case when public.current_user_role() = 'manager' then line_items
       else regexp_replace(line_items, '[ \t]*[·|]?[ \t]*(-[ \t]*)?₪[ \t]*-?[ \t]*[0-9.,]*[0-9][0-9.,]*|[ \t]*[·|]?[ \t]*-?[0-9.,]*[0-9][0-9.,]*[ \t]*(₪|ש["״'']?ח(?![֐-׿]))', '', 'g')
  end as line_items,
  status, invoice_type, external_link, drive_file_link,
  drive_folder_link, message_link, sender_name, email_sender, received_at,
  ai_confidence, ai_missing_fields, is_duplicate, has_error, error_reason,
  execution_log_url,
  -- The original email body prints the totals. Not an employee's to read.
  case when public.current_user_role() = 'manager' then html_content end as html_content,
  transferred_at, created_at, partial_return,
  gmail_message_id, email_subject, gmail_label_source, month_folder_link, storage_url,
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
      to_jsonb(regexp_replace(line_items #>> '{}', '[ \t]*[·|]?[ \t]*(-[ \t]*)?₪[ \t]*-?[ \t]*[0-9.,]*[0-9][0-9.,]*|[ \t]*[·|]?[ \t]*-?[0-9.,]*[0-9][0-9.,]*[ \t]*(₪|ש["״'']?ח(?![֐-׿]))', '', 'g'))
    when jsonb_typeof(line_items) = 'array' then
      (select coalesce(jsonb_agg(
                case when jsonb_typeof(e) = 'string'
                     then to_jsonb(regexp_replace(e #>> '{}', '[ \t]*[·|]?[ \t]*(-[ \t]*)?₪[ \t]*-?[ \t]*[0-9.,]*[0-9][0-9.,]*|[ \t]*[·|]?[ \t]*-?[0-9.,]*[0-9][0-9.,]*[ \t]*(₪|ש["״'']?ח(?![֐-׿]))', '', 'g'))
                     else e - 'price' - 'unit_price' - 'total' - 'amount' end), '[]'::jsonb)
         from jsonb_array_elements(line_items) e)
    else null
  end as line_items,
  supplier_name, source_email, received_at, drive_file_link,
  gmail_message_id, email_subject, message_link, storage_url,
  stage, employee_id, intake_source, paired_note_id, receipt_settled_at,
  is_duplicate, duplicate_of, notes
from public.delivery_notes
where public.current_user_role() is not null;

grant select on public.delivery_notes_v to anon, authenticated;

commit;
