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
