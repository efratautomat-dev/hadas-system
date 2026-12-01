-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║  DEPLOY-SAFETY-NET.sql — before and after the big update, on PRODUCTION    ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
--
-- READ-ONLY. Every statement here is a SELECT. Run each block on its own in the
-- SQL Editor of the PRODUCTION project and download the result
-- (Results → Download → CSV). The order is in spec/DEPLOY-PLAN.md §1.
--
--   §0  probe     — what is already in production, and how many rows each
--                   irreversible migration is about to touch
--   §1  export    — for every value those migrations overwrite or delete, the
--                   UPDATE that puts it back (save the CSVs: they ARE the rollback)
--   §2  snapshot  — balance per supplier + counts by status; run BEFORE and AFTER
--
-- The migrations that change or delete existing data (25.11–28.11):
--
--   20261128000000_payment_no_status          payments.status  → 'paid' (all but cancelled)
--   20261128010000_orders_no_partial_unarrive orders.status 'order_partial' → 'order_arrived'
--   20261128020000_delivery_notes_no_approvals delivery_notes stage 'awaiting_approval'
--                                                → stage 'in_ledger', status 'archived';
--                                             delivery_note_invoices.approved_at/_by DROPPED;
--                                             app_settings dn_match_mode / dn_hide_pending DELETED
--   20261128030000_statement_manual_check_only alerts statement_mismatch (open) → resolved;
--                                             vendor_statements.status matched|mismatch → needs_review
--   20261128100700_return_three_states        returns.status rewritten (זוכתה / נדחתה / ממתינה לזיכוי);
--                                             returns.credit_invoice_id filled (new column — nothing lost)
--   FLAG-RETRO-DUPLICATES.sql step 2          invoices.is_duplicate → true on the later of each pair
--
-- Everything else in the update ADDS (tables, columns, policies, views, indexes).
-- delivery_note_invoices.approved_at/_by are ADDED by 20261125030000 in this same
-- update and dropped by 20261128020000 — production never had them, so nothing
-- there is lost. §0 confirms it.


-- ════════════════════════════════════════════════════════════════════════════
-- §0  PROBE — send the result to Claude before going on
-- ════════════════════════════════════════════════════════════════════════════

-- 0.1  Which of the update's columns/tables already exist (expected: all false).
select 'delivery_note_invoices.approved_at' as what, exists (select 1 from information_schema.columns where table_schema='public' and table_name='delivery_note_invoices' and column_name='approved_at') as already_there
union all select 'returns.credit_invoice_id', exists (select 1 from information_schema.columns where table_schema='public' and table_name='returns' and column_name='credit_invoice_id')
union all select 'orders.carried_by',         exists (select 1 from information_schema.columns where table_schema='public' and table_name='orders' and column_name='carried_by')
union all select 'invoices.duplicate_ok',     exists (select 1 from information_schema.columns where table_schema='public' and table_name='invoices' and column_name='duplicate_ok')
union all select 'table record_notes',        exists (select 1 from information_schema.tables  where table_schema='public' and table_name='record_notes')
union all select 'table invoice_payments',    exists (select 1 from information_schema.tables  where table_schema='public' and table_name='invoice_payments')
union all select 'table deletion_log',        exists (select 1 from information_schema.tables  where table_schema='public' and table_name='deletion_log')
union all select 'table job_health',          exists (select 1 from information_schema.tables  where table_schema='public' and table_name='job_health')
-- columns the snapshot below relies on (expected: all true)
union all select 'NEEDED suppliers.payment_arrangement', exists (select 1 from information_schema.columns where table_schema='public' and table_name='suppliers' and column_name='payment_arrangement')
union all select 'NEEDED suppliers.opening_balance',     exists (select 1 from information_schema.columns where table_schema='public' and table_name='suppliers' and column_name='opening_balance')
union all select 'NEEDED payments.receipt_settled_at',   exists (select 1 from information_schema.columns where table_schema='public' and table_name='payments' and column_name='receipt_settled_at')
union all select 'NEEDED table ledger_resets',           exists (select 1 from information_schema.tables  where table_schema='public' and table_name='ledger_resets')
-- three migrations the plan assumes are ALREADY in production (review 01.12, finding 11)
union all select 'NEEDED table backup_runs (20261007)',          exists (select 1 from information_schema.tables  where table_schema='public' and table_name='backup_runs')
union all select 'NEEDED table ledger_marks (20261021010000)',    exists (select 1 from information_schema.tables  where table_schema='public' and table_name='ledger_marks')
union all select 'NEEDED suppliers_v.partial_return (20261021)', exists (select 1 from information_schema.columns where table_schema='public' and table_name='suppliers_v' and column_name='partial_return')
-- the returns view this update creates (expected: false)
union all select 'returns_v',                                    exists (select 1 from information_schema.views   where table_schema='public' and table_name='returns_v');

-- 0.2  How many rows each irreversible step will change.
select 'payments → paid · status ' || coalesce(status, '∅') as step, count(*) as rows from public.payments where status is null or status not in ('paid', 'cancelled') group by status
union all select 'orders partial → arrived',    count(*) from public.orders          where status = 'order_partial'
union all select 'delivery_notes awaiting_approval', count(*) from public.delivery_notes where stage = 'awaiting_approval'
union all select 'app_settings dn_* deleted',   count(*) from public.app_settings    where key in ('dn_match_mode', 'dn_hide_pending')
union all select 'statement_mismatch alerts closed', count(*) from public.alerts     where type = 'statement_mismatch' and status is distinct from 'resolved'
union all select 'vendor_statements → needs_review', count(*) from public.vendor_statements where status in ('matched', 'mismatch')
union all select 'returns (status may be rewritten)', count(*) from public.returns
-- Review 01.12, finding 7: closed returns that WILL RE-OPEN as ממתינה לזיכוי —
-- closed, but nothing on them says a credit came (no credit invoice, number,
-- amount or date). Look at them before going on; export 1.7 restores them.
union all select 'returns closed → RE-OPENED as ממתינה לזיכוי', count(*) from public.returns
  where btrim(coalesce(status, '')) in ('אושר', 'הסתיים')
    and btrim(coalesce(supplier_credit_note_number, '')) = ''
    and supplier_credit_note_amount is null and supplier_credit_note_date is null
-- The rows FLAG-RETRO-DUPLICATES-STEP2 will touch, counted by ITS rule (any
-- earlier row of the group with the same amount; a missing amount is never
-- "the same") — so this number and step 7's result agree.
union all select 'retro, later rows: SAME amount → is_duplicate, leave the balance', count(*) from (
  select r.*, exists (select 1 from public.invoices e
                       where e.supplier_id = r.supplier_id and btrim(e.invoice_number) = btrim(r.invoice_number)
                         and coalesce(e.total_amount, 0) >= 0 and not coalesce(e.is_duplicate, false)
                         and (e.created_at, e.id) < (r.created_at, r.id)
                         and r.total_amount is not null and e.total_amount = r.total_amount) as same_amount,
         exists (select 1 from public.invoices e
                  where e.supplier_id = r.supplier_id and btrim(e.invoice_number) = btrim(r.invoice_number)
                    and coalesce(e.total_amount, 0) >= 0 and not coalesce(e.is_duplicate, false)
                    and (e.created_at, e.id) < (r.created_at, r.id)) as is_later
  from public.invoices r
  where r.supplier_id is not null and btrim(coalesce(r.invoice_number, '')) <> ''
    and coalesce(r.total_amount, 0) >= 0 and not coalesce(r.is_duplicate, false)) x
  where x.is_later and x.same_amount
union all select 'retro, later rows: DIFFERENT amount → alert only (still counted)', count(*) from (
  select r.*, exists (select 1 from public.invoices e
                       where e.supplier_id = r.supplier_id and btrim(e.invoice_number) = btrim(r.invoice_number)
                         and coalesce(e.total_amount, 0) >= 0 and not coalesce(e.is_duplicate, false)
                         and (e.created_at, e.id) < (r.created_at, r.id)
                         and r.total_amount is not null and e.total_amount = r.total_amount) as same_amount,
         exists (select 1 from public.invoices e
                  where e.supplier_id = r.supplier_id and btrim(e.invoice_number) = btrim(r.invoice_number)
                    and coalesce(e.total_amount, 0) >= 0 and not coalesce(e.is_duplicate, false)
                    and (e.created_at, e.id) < (r.created_at, r.id)) as is_later
  from public.invoices r
  where r.supplier_id is not null and btrim(coalesce(r.invoice_number, '')) <> ''
    and coalesce(r.total_amount, 0) >= 0 and not coalesce(r.is_duplicate, false)) y
  where y.is_later and not y.same_amount
union all select 'invoices in retro duplicate pairs (incl. the keeper)', count(*) from public.invoices i
  where i.supplier_id is not null and btrim(coalesce(i.invoice_number, '')) <> ''
    and coalesce(i.total_amount, 0) >= 0 and not coalesce(i.is_duplicate, false)
    and (i.supplier_id, btrim(i.invoice_number)) in (
      select supplier_id, btrim(invoice_number) from public.invoices
      where supplier_id is not null and btrim(coalesce(invoice_number, '')) <> ''
        and coalesce(total_amount, 0) >= 0 and not coalesce(is_duplicate, false)
      group by 1, 2 having count(*) > 1);


-- 0.3  The returns 0.2 says will re-open — one row each, to look at (finding 7).
select id, supplier_id, date, status, reason, created_by, created_at
from public.returns
where btrim(coalesce(status, '')) in ('אושר', 'הסתיים')
  and btrim(coalesce(supplier_credit_note_number, '')) = ''
  and supplier_credit_note_amount is null and supplier_credit_note_date is null
order by date desc;


-- ════════════════════════════════════════════════════════════════════════════
-- §1  EXPORT — each query returns the SQL that restores today's values.
--     Download each as CSV, named as in the comment. An empty result = nothing
--     that step overwrites (still save it, so the folder is complete).
-- ════════════════════════════════════════════════════════════════════════════

-- 1.1  → export-1-payments-status.csv
select format('update public.payments set status = %L where id = %L;', status, id) as rollback_sql
from public.payments
where status is null or status not in ('paid', 'cancelled')
order by id;

-- 1.2  → export-2-orders-status.csv
--      (restoring needs the old check first: alter table public.orders drop constraint orders_status_check;)
select format('update public.orders set status = %L where id = %L;', status, id) as rollback_sql
from public.orders
where status = 'order_partial'
order by id;

-- 1.3  → export-3-delivery-notes-stage.csv
--      (restoring needs: alter table public.delivery_notes drop constraint delivery_notes_stage_check;)
select format('update public.delivery_notes set stage = %L, status = %L where id = %L;', stage, status, id) as rollback_sql
from public.delivery_notes
where stage = 'awaiting_approval'
order by id;

-- 1.4  → export-4-app-settings.csv
select format('insert into public.app_settings (key, value) values (%L, %L) on conflict (key) do update set value = excluded.value;', key, value) as rollback_sql
from public.app_settings
where key in ('dn_match_mode', 'dn_hide_pending')
order by key;

-- 1.5  → export-5-statement-alerts.csv
select format('update public.alerts set status = %L, resolved_at = %L where id = %L;', status, resolved_at, id) as rollback_sql
from public.alerts
where type = 'statement_mismatch' and status is distinct from 'resolved'
order by id;

-- 1.6  → export-6-vendor-statements.csv
select format('update public.vendor_statements set status = %L where id = %L;', status, id) as rollback_sql
from public.vendor_statements
where status in ('matched', 'mismatch')
order by id;

-- 1.7  → export-7-returns-status.csv   (every return — the rewrite can touch any)
select format('update public.returns set status = %L where id = %L;', status, id) as rollback_sql
from public.returns
order by id;

-- 1.8  → export-8-invoices-is-duplicate.csv
--      The current flag of every invoice in a retro pair. (The rollback in
--      DEPLOY-PLAN §2 also finds them through the alerts the script raises.)
select format('update public.invoices set is_duplicate = %L where id = %L;', coalesce(is_duplicate, false), id) as rollback_sql
from public.invoices i
where i.supplier_id is not null and btrim(coalesce(i.invoice_number, '')) <> ''
  and (i.supplier_id, btrim(i.invoice_number)) in (
    select supplier_id, btrim(invoice_number) from public.invoices
    where supplier_id is not null and btrim(coalesce(invoice_number, '')) <> ''
    group by 1, 2 having count(*) > 1)
order by id;


-- ════════════════════════════════════════════════════════════════════════════
-- §2  SNAPSHOT — run BEFORE (→ snapshot-before-*.csv) and AFTER (→ snapshot-after-*.csv)
-- ════════════════════════════════════════════════════════════════════════════
--
-- The balance is the ledger engine's rule, in SQL (src/lib/ledgerEngine.ts —
-- unchanged by this update):
--   opening_balance + Σ invoices − Σ payments, where
--   · invoices: is_duplicate or has_error count 0; credit notes are negative already
--   · payments: cancelled count 0; a receipted payment (receipt_settled_at) counts 0
--   · a ledger reset on day D: everything dated ≤ D, every undated row and the
--     opening balance are zeroed — only movements after D count
--   · a supplier בהסדר תשלום shows 0
-- Numbers are rounded to the agora.

-- 2.1  → snapshot-{before|after}-balances.csv
with last_reset as (
  select supplier_id, max(reset_on) as d from public.ledger_resets group by supplier_id
),
inv as (
  select i.supplier_id, sum(coalesce(i.total_amount, 0)) as total
  from public.invoices i
  left join last_reset r on r.supplier_id = i.supplier_id
  where not coalesce(i.is_duplicate, false) and not coalesce(i.has_error, false)
    and (r.d is null or (i.invoice_date is not null and i.invoice_date::date > r.d::date))
  group by i.supplier_id
),
pay as (
  select p.supplier_id, sum(coalesce(p.amount, 0)) as total
  from public.payments p
  left join last_reset r on r.supplier_id = p.supplier_id
  where p.status is distinct from 'cancelled' and p.receipt_settled_at is null
    and (r.d is null or (p.payment_date is not null and p.payment_date::date > r.d::date))
  group by p.supplier_id
)
select s.id as supplier_id, s.name,
       case when coalesce(s.payment_arrangement, false) then 0
            else round((case when r.d is null then coalesce(s.opening_balance, 0) else 0 end)
                       + coalesce(inv.total, 0) - coalesce(pay.total, 0), 2)
       end as balance
from public.suppliers s
left join last_reset r on r.supplier_id = s.id
left join inv on inv.supplier_id = s.id
left join pay on pay.supplier_id = s.id
order by s.id;

-- 2.2  → snapshot-{before|after}-fingerprint.csv
--      ONE row. Same row before and after = no balance moved.
with last_reset as (
  select supplier_id, max(reset_on) as d from public.ledger_resets group by supplier_id
),
inv as (
  select i.supplier_id, sum(coalesce(i.total_amount, 0)) as total
  from public.invoices i left join last_reset r on r.supplier_id = i.supplier_id
  where not coalesce(i.is_duplicate, false) and not coalesce(i.has_error, false)
    and (r.d is null or (i.invoice_date is not null and i.invoice_date::date > r.d::date))
  group by i.supplier_id
),
pay as (
  select p.supplier_id, sum(coalesce(p.amount, 0)) as total
  from public.payments p left join last_reset r on r.supplier_id = p.supplier_id
  where p.status is distinct from 'cancelled' and p.receipt_settled_at is null
    and (r.d is null or (p.payment_date is not null and p.payment_date::date > r.d::date))
  group by p.supplier_id
),
bal as (
  select s.id, case when coalesce(s.payment_arrangement, false) then 0
    else round((case when r.d is null then coalesce(s.opening_balance, 0) else 0 end)
               + coalesce(inv.total, 0) - coalesce(pay.total, 0), 2) end as balance
  from public.suppliers s
  left join last_reset r on r.supplier_id = s.id
  left join inv on inv.supplier_id = s.id
  left join pay on pay.supplier_id = s.id
)
select count(*) as suppliers,
       sum(balance) as total_balance,
       md5(string_agg(id || ':' || balance::text, ',' order by id)) as fingerprint
from bal;

-- 2.3  → snapshot-{before|after}-counts.csv
--      (No Hebrew in this SQL on purpose: copied from a terminal it reverses.)
select 'invoices' as tbl, coalesce(status, '∅') || case when coalesce(is_duplicate, false) then ' · duplicate' else '' end as bucket,
       count(*) as rows, round(sum(coalesce(total_amount, 0)), 2) as amount
from public.invoices group by 2
union all
select 'payments', coalesce(status, '∅'), count(*), round(sum(coalesce(amount, 0)), 2) from public.payments group by 2
union all
select 'delivery_notes', coalesce(stage, '∅') || ' / ' || coalesce(status, '∅'), count(*), null from public.delivery_notes group by 2
union all
select 'orders', coalesce(status, '∅') || ' / ' || coalesce(customer_status, '—'), count(*), null from public.orders group by 2
union all
select 'returns', coalesce(status, '∅'), count(*), null from public.returns group by 2
union all
select 'vendor_statements', coalesce(status, '∅'), count(*), null from public.vendor_statements group by 2
union all
select 'alerts (open)', type, count(*), null from public.alerts where status is distinct from 'resolved' group by 2
union all
select 'suppliers', case when coalesce(payment_arrangement, false) then 'arrangement' else 'regular' end, count(*), null from public.suppliers group by 2
order by 1, 2;
