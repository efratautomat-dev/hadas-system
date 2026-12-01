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
