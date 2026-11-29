-- Backup retention (backup-run, pruneOldBackups): a run whose Drive folder was
-- moved to the bin is stamped here, so it is never trashed twice and the
-- Settings panel can tell a pruned backup from a live one.
alter table public.backup_runs add column if not exists pruned_at timestamptz;
