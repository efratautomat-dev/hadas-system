-- ============================================================================
-- CRON-ADD-TIMEOUTS.sql   —   ⚠️ ACTS. Run once in the SQL Editor (hadas-system).
-- ----------------------------------------------------------------------------
-- pg_net's net.http_post waits FIVE SECONDS by default. The scheduled calls that
-- were created without timeout_milliseconds therefore record every run as
-- timed_out = true with no status code in net._http_response — even when the
-- function finished fine (seen 01.12.2026: a test invoice ingested in full, the
-- reply logged as a timeout). The function's own work is not affected; only the
-- record of its answer is lost.
--
-- What this does, per job, through cron.alter_job (so `active` and `schedule`
-- are untouched, and the x-hadas-key inside the command is never shown or typed):
--   · a command that already has timeout_milliseconds → its value is set;
--   · otherwise the argument is added as the FIRST named argument of
--     net.http_post — only when the call uses named arguments (url := …),
--     which is the form every job here was created in. Anything else is
--     skipped and named in a NOTICE.
-- Values (milliseconds):
--   invoices-ingest-cron  150000  the edge function's own wall clock is 150 s
--   payments-ingest-cron   60000  a short run
--   backup-weekly-cron    300000  as SCHEDULE-DB-BACKUP.sql
--   matching-weekly-cron  120000  as SCHEDULE-MATCHING-RUN.sql
-- Re-running is safe: the second run only re-sets the same values.
-- ============================================================================

do $$
declare
  j record; ms int; cmd text; n int := 0;
begin
  for j in
    select jobid, jobname, command from cron.job
     where jobname in ('invoices-ingest-cron', 'payments-ingest-cron', 'backup-weekly-cron', 'matching-weekly-cron')
       and command ~* 'net\.http_post\s*\('
  loop
    ms := case j.jobname
            when 'invoices-ingest-cron' then 150000
            when 'payments-ingest-cron' then  60000
            when 'backup-weekly-cron'   then 300000
            when 'matching-weekly-cron' then 120000
          end;
    if j.command ~* 'timeout_milliseconds\s*:=' then
      cmd := regexp_replace(j.command, 'timeout_milliseconds\s*:=\s*[0-9]+', 'timeout_milliseconds := ' || ms, 'i');
    elsif j.command ~* 'net\.http_post\s*\(\s*url\s*:=' then
      cmd := regexp_replace(j.command, '(net\.http_post\s*\()', '\1 timeout_milliseconds := ' || ms || ', ', 'i');
    else
      raise notice 'SKIPPED %: net.http_post is not called with named arguments — send Claude the job name', j.jobname;
      continue;
    end if;
    if cmd is distinct from j.command then
      perform cron.alter_job(j.jobid, command := cmd);
      n := n + 1;
    end if;
    raise notice '%: timeout_milliseconds = %', j.jobname, ms;
  end loop;
  raise notice '% job(s) changed', n;
end $$;

-- ── Check (no key shown) ─────────────────────────────────────────────────────
select jobname, active, schedule,
       command ~* 'timeout_milliseconds' as has_timeout,
       (regexp_match(command, 'timeout_milliseconds\s*:=\s*([0-9]+)', 'i'))[1] as timeout_ms
from cron.job
where command ~* 'net\.http_post'
order by jobname;
