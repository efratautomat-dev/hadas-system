-- ============================================================================
-- SCHEDULE-MATCHING-RUN.sql   —   ⚠️ THIS ONE ACTS. It creates a weekly cron job.
-- ----------------------------------------------------------------------------
-- The weekly matching job (owner, 17.11.2026): every Sunday morning
-- `POST hadas-api/matching/run` closes what is unambiguous —
--   · payment ↔ invoice, only pairs unique on BOTH sides, never a pair she undid,
--     and only while Settings → התאמות → "סגירה אוטומטית" is on
--     (app_settings `payment_auto_match` != 'off');
--   · delivery note ↔ invoice (exactly one candidate), approved at once only in
--     "התאמה אוטומטית מוחלטת" (`dn_match_mode` = 'auto');
--   · credit note → return.
-- It writes `matching_last_run` (shown in Settings → התאמות) and one
-- system_logs line (source = 'matching'). Without `matching_start_date` it does
-- nothing and answers `{ linked: 0, reason: 'no_start_date' }`.
--
-- WHEN — "ראשון 06:00". pg_cron runs in UTC, and Israel moves between UTC+2 and
-- UTC+3, so no single UTC hour is 06:00 all year. '0 4 * * 0' = Sunday 04:00 UTC
-- = 06:00 in winter (IST), 07:00 in summer (IDT). Running an hour LATE in summer
-- is the safe side: the job only ever closes what a person could have closed,
-- and nobody is waiting on it at 06:00. (Change to '0 3 * * 0' for 06:00 in
-- summer / 05:00 in winter if the owner prefers.)
--
-- SAME SHAPE AS SCHEDULE-DB-BACKUP.sql, for the same reason: the credentials never
-- leave the database. The ingest cron already holds the exact headers this call
-- needs (Authorization + x-hadas-key), so they are read out of cron.job and
-- handed straight to cron.schedule. Nothing is printed but the job id, and no
-- secret reaches a file, a shell history or a log. hadas-api treats a valid
-- x-hadas-key as the machine identity (role manager), which is what lets the
-- cron call a manager-only route.
-- ⚠️ spec/10-SECURITY.md: the x-hadas-key header is on its way out (JWT-only,
--    decided 25.08). When that lands, this job moves with the other three.
--
-- ⚠️ RUN IT BY HAND FIRST. Settings → התאמות → "הרץ עכשיו", then read the
-- three lists and the activity log. Never schedule a job whose first run nobody
-- has seen.
--
-- Requires: pg_net + pg_cron (both already in use by the ingest schedule).
-- Prerequisite: `supabase db push` (step ג migrations) and
--               `supabase functions deploy hadas-api`.
-- Re-running this file with the job already present: cron.schedule() with an
-- existing job name UPDATES that job (pg_cron ≥ 1.3), so it is safe to repeat.
-- ============================================================================

-- No key found = nothing sent (review 01.12, small 13): with no x-hadas-key in
-- the ingest job's command, regexp_match is NULL and the call would answer 401
-- quietly (or a schedule would fail every run). Refuse, loudly, first.
do $guard$
declare k text;
begin
  select (regexp_match(command, $re$'x-hadas-key',\s*'([^']+)'$re$))[1] into k
    from cron.job where jobname = 'invoices-ingest-cron';
  if k is null then
    raise exception 'invoices-ingest-cron has no x-hadas-key in its command — nothing done. Fix the key source first.';
  end if;
end
$guard$;

with j as (
  select command from cron.job where jobname = 'invoices-ingest-cron'
),
h as (
  select
    -- Same project, different function: only the tail of the URL changes.
    regexp_replace(
      (regexp_match(command, $re$url\s*:=\s*'([^']+)'$re$))[1],
      'invoices-ingest$', 'hadas-api/matching/run'
    )                                                                as url,
    (regexp_match(command, $re$'Authorization',\s*'([^']+)'$re$))[1] as auth,
    (regexp_match(command, $re$'x-hadas-key',\s*'([^']+)'$re$))[1]   as key
  from j
)
select cron.schedule(
  'matching-weekly-cron',
  '0 4 * * 0',                      -- Sunday 04:00 UTC = 06:00 Israel (winter)
  format($cmd$
    select net.http_post(
      url     := %L,
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', %L,
        'x-hadas-key',   %L
      ),
      body := '{}'::jsonb,
      -- The run reads every invoice, payment and delivery note. pg_net's 5-second
      -- default would record a timeout while the function is still working.
      -- The HTTP reply is a convenience; `matching_last_run` and system_logs are
      -- the record, and the function writes both itself.
      timeout_milliseconds := 120000
    );
  $cmd$, h.url, h.auth, h.key)
) as job_id
from h;


-- ── Checking it ─────────────────────────────────────────────────────────────
-- select jobid, jobname, schedule, active from cron.job where jobname = 'matching-weekly-cron';
--
-- Whether the REQUEST was made:
-- select status, start_time, return_message
--   from cron.job_run_details
--   where jobid = (select jobid from cron.job where jobname = 'matching-weekly-cron')
--   order by start_time desc limit 5;
--
-- What the run did (the question that matters):
-- select value from app_settings where key = 'matching_last_run';
-- select "timestamp", level, message, context->>'action'
--   from system_logs where source = 'matching' order by "timestamp" desc limit 5;
--
-- ── Stopping it ─────────────────────────────────────────────────────────────
-- Pausing payments only: Settings → התאמות → switch "סגירה אוטומטית" off
--   (the run still links delivery notes and credits).
-- Stopping the whole job:  select cron.unschedule('matching-weekly-cron');
