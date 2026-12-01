-- Who deleted what, and when (owner, 29.11.2026).
--
-- Deleting an invoice removed the row, trashed its Drive file, removed its
-- Storage copy and its alerts — and left no trace anywhere that it had ever
-- existed. A balance that changed overnight could not be explained.
--
-- One row per deletion, written by hadas-api after the delete succeeds:
-- the caller's verified email (or 'cron' for the machine key), the record id,
-- a one-line Hebrew summary, and the row as it was, whole, in `snapshot` — so
-- what was deleted can be read back, and if need be re-entered.
--
-- Service-role only (RLS on, no policies): written by the API, read in the SQL
-- editor or from the backup. Kept forever: deletions are rare and this is the
-- record of them.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

create table if not exists public.deletion_log (
  id          bigint generated always as identity primary key,
  deleted_at  timestamptz not null default now(),
  deleted_by  text        not null,
  table_name  text        not null,
  record_id   text        not null,
  summary     text,
  snapshot    jsonb
);

create index if not exists deletion_log_deleted_at_idx on public.deletion_log (deleted_at desc);

alter table public.deletion_log enable row level security;

commit;
