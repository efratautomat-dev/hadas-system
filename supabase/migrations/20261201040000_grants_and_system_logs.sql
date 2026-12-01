-- ============================================================================
-- Function grants, and system_logs for the manager only (second review, 01.12)
-- ----------------------------------------------------------------------------
-- 1. Supabase grants EXECUTE on every new function in `public` to anon and
--    authenticated BY NAME (default privileges). `revoke … from public` does not
--    touch those grants. A SECURITY DEFINER function runs as its owner, so an
--    open one is a door around RLS:
--      merge_suppliers        — re-points a supplier's rows and DELETES a card.
--                               Closed in production today (checked 01.12); the
--                               migration that re-creates it closes it again.
--      backup_table_inventory — every table and its row count (20261201030000).
--      get_my_role            — production-only (not in the migrations); the
--                               caller's role. Authenticated users need it; the
--                               anonymous key does not.
--    current_user_role() stays open: every RLS policy and *_v view calls it.
-- 2. system_logs: no migration ever enabled RLS on it, and its context carries
--    amounts. Manager read only; every write is the service role's (functions).
-- ============================================================================
begin;

revoke execute on function public.merge_suppliers(text, text) from public, anon, authenticated;
revoke execute on function public.backup_table_inventory()     from public, anon, authenticated;
do $$
begin
  -- get_my_role exists only where it was created by hand; any signature.
  perform 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_my_role';
  if found then
    execute (
      -- From PUBLIC too: Postgres grants EXECUTE to PUBLIC by default, and anon
      -- inherits it — a revoke from anon alone leaves it callable (checked on a
      -- scratch Postgres, 01.12). Authenticated keeps it, by name.
      select string_agg(format('revoke execute on function %1$s from public, anon; grant execute on function %1$s to authenticated, service_role', p.oid::regprocedure), '; ')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'get_my_role');
  end if;
end $$;

alter table public.system_logs enable row level security;
drop policy if exists "managers read system logs" on public.system_logs;
create policy "managers read system logs" on public.system_logs
  for select to authenticated
  using (public.current_user_role() = 'manager');
revoke all on public.system_logs from anon;
revoke insert, update, delete, truncate on public.system_logs from authenticated;
grant select on public.system_logs to authenticated;

commit;
