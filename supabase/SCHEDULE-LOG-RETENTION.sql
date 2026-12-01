-- ============================================================================
-- SCHEDULE-LOG-RETENTION.sql   —   ⚠️ THIS ONE ACTS. It creates four cron jobs.
-- ----------------------------------------------------------------------------
-- Run once in the Supabase SQL Editor of the project it is meant for. Running it
-- again is safe: cron.schedule with an existing job name replaces that job.
--
-- WHY (29.11.2026): system_logs is the only unbounded table. One email stuck in
-- a payments-ingest retry loop grew it to 203 MB of a 432 MB database, on the
-- free tier's 500 MB limit, and nothing warned anyone. Two guards:
--
--   1. system-logs-retention — daily 02:30 UTC: delete log rows older than 30
--      days. A daily DELETE of one day's rows is small; autovacuum makes the
--      space reusable. (It does not shrink the file — that is VACUUM FULL, run
--      by hand once for the backlog, never on a schedule: it locks the table.)
--
--   2. db-size-watch — daily 06:00 UTC: when the database is over 400 MB, raise
--      ONE `db_size_warning` alert in the app. While one is still open (not
--      'resolved'), no second is raised; once she marks it handled and the size
--      is still over, the next day raises a fresh one.
--
-- Needs no secret: both jobs are plain SQL inside the database, no HTTP call.
-- Requires pg_cron (already in use by the ingest and backup schedules).
--
-- Undo:   select cron.unschedule('system-logs-retention');
--         select cron.unschedule('db-size-watch');
--         select cron.unschedule('job-health-watch');
--         select cron.unschedule('cron-history-retention');
-- Needs migration 20261129040000_job_health.sql applied first.
-- Check:  select jobid, jobname, schedule, active from cron.job
--         where jobname in ('system-logs-retention', 'db-size-watch');
--         select status, return_message, start_time from cron.job_run_details
--         where jobid in (select jobid from cron.job
--                         where jobname in ('system-logs-retention','db-size-watch'))
--         order by start_time desc limit 10;
-- ============================================================================

select cron.schedule(
  'system-logs-retention',
  '30 2 * * *',
  $$ delete from public.system_logs where "timestamp" < now() - interval '30 days' $$
);

select cron.schedule(
  'db-size-watch',
  '0 6 * * *',
  $$
  insert into public.alerts (type, title, message, status, payload)
  select
    'db_size_warning',
    'המסד מתקרב למגבלת האחסון',
    'גודל המסד ' || round(pg_database_size(current_database()) / 1048576.0)::text ||
      'MB — מעל סף ההתראה של 400MB (המגבלה בתוכנית החינמית: 500MB). ' ||
      'כדאי לבדוק איזו טבלה גדלה, לפני שהמסד נחסם לכתיבה.',
    'unread',
    jsonb_build_object(
      'sizeMb',      round(pg_database_size(current_database()) / 1048576.0),
      'thresholdMb', 400,
      'limitMb',     500
    )
  where pg_database_size(current_database()) > 400 * 1048576::bigint
    and not exists (
      select 1 from public.alerts
      where type = 'db_size_warning' and status is distinct from 'resolved'
    )
  $$
);

-- ── 3 · job-health-watch — hourly: a job that STOPPED is reported too ────────
-- Each scheduled function stamps public.job_health on every run
-- (_shared/job-health.ts) and raises its own alert when it keeps FAILING. A job
-- that stops RUNNING cannot report anything — and pg_cron reports even a 500 as
-- "succeeded". This reads the stamps: an ACTIVE cron job whose function has not
-- succeeded within its window gets ONE `job_stale` alert (none while one is
-- open; the job's next success resolves it). A job switched off on purpose
-- (cron.job.active = false — payments-ingest at Hadas) is left alone.
--   invoices-ingest / payments-ingest: every 5 min  → stale after 1 hour
--   backup-run:                         daily        → stale after 2 days
--   matching-run:                       weekly       → stale after 8 days
select cron.schedule(
  'job-health-watch',
  '17 * * * *',
  $$
  insert into public.alerts (type, title, message, status, payload)
  select 'job_stale',
         'משימה אוטומטית הפסיקה לרוץ',
         w.label || ' לא הצליחה לרוץ מאז ' ||
           coalesce(to_char(h.last_ok_at at time zone 'Asia/Jerusalem', 'DD/MM HH24:MI'), 'מעולם') ||
           '. ' || coalesce('השגיאה האחרונה: ' || left(h.last_error, 200), 'אין רישום של כישלון — ייתכן שהמשימה פשוט לא נקראת.'),
         'unread',
         jsonb_build_object('job', w.job, 'lastOkAt', h.last_ok_at, 'cronJob', w.cron_job)
  from (values
    ('invoices-ingest', 'invoices-ingest-cron', 'קליטת מסמכים מהמייל',   interval '1 hour'),
    ('payments-ingest', 'payments-ingest-cron', 'קליטת תשלומים מהמייל',  interval '1 hour'),
    ('backup-run',      'backup-weekly-cron',   'הגיבוי היומי',          interval '2 days'),
    ('matching-run',    'matching-weekly-cron', 'הרצת ההתאמות השבועית',  interval '8 days')
  ) as w(job, cron_job, label, window_len)
  join cron.job c on c.jobname = w.cron_job and c.active
  join public.job_health h on h.job = w.job
  where (h.last_ok_at is null or h.last_ok_at < now() - w.window_len)
    and not exists (
      select 1 from public.alerts a
      where a.type = 'job_stale' and a.payload->>'job' = w.job and a.status is distinct from 'resolved'
    )
  $$
);

-- ── 4 · cron's own run history — kept a week ─────────────────────────────────
-- cron.job_run_details is never purged by pg_cron; at ~600 rows a day it grows
-- toward the same 500 MB limit system_logs did.
select cron.schedule(
  'cron-history-retention',
  '45 2 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '7 days' $$
);
