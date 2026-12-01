-- backup_table_inventory() — service role only (review 01.12, small 12)
--
-- 20261007000000 revoked it from PUBLIC, but Supabase grants EXECUTE on new
-- functions to anon and authenticated by default privileges, by name — a revoke
-- from PUBLIC does not touch those. It lists every table and its row count:
-- nothing an employee (or the anon key) needs.
revoke execute on function public.backup_table_inventory() from public, anon, authenticated;
