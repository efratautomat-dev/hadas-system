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
