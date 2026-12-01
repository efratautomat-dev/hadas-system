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
