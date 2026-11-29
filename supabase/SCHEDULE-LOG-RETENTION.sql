-- ============================================================================
-- SCHEDULE-LOG-RETENTION.sql   —   ⚠️ THIS ONE ACTS. It creates two cron jobs.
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
