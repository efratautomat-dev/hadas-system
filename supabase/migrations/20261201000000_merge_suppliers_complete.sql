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
