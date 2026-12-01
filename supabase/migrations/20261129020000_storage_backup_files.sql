-- The index of the Storage-only files the backup has copied to Drive
-- (backup-run, backupStorageOnlyFiles). One row per object copied, so a daily
-- run copies only what is new. `source_version` is the object's updated_at for
-- the branding bucket, where the logo is overwritten in place; null elsewhere,
-- where a path never changes content.
--
-- Service-role only, like every other backup table.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

create table if not exists public.storage_backup_files (
  bucket          text        not null,
  path            text        not null,
  source_version  text,
  drive_file_id   text        not null,
  bytes           bigint,
  backed_up_at    timestamptz not null default now(),
  primary key (bucket, path)
);

alter table public.storage_backup_files enable row level security;

commit;
