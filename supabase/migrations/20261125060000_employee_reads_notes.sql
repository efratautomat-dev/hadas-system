-- ════════════════════════════════════════════════════════════════════════════════
-- Employees read supplier notes; orders stay readable to them (step ג)
--
-- 1. supplier_notes. 20260819000000 made the table manager-only (FOR ALL), so on
--    the employee's supplier card the "הערה על הספק" silently came back empty —
--    the RLS denial looks exactly like "no notes". The employee screens now show
--    the supplier's notes, so she gets SELECT. Writing stays as it was: managers,
--    and hadas-api (POST /supplier-notes is not in employeeMayAccess).
--
-- 2. orders(id, customer_name). The notes panel's thread source reads these two
--    columns to know whether a thread on an order belongs on the customers' tab.
--    20260823000000 already lets every allowed user read orders; this re-asserts
--    that policy by name so the read cannot be lost to a later hand edit. Orders
--    carry no money, so there is no column to mask.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

drop policy if exists "employees read supplier notes" on public.supplier_notes;
create policy "employees read supplier notes" on public.supplier_notes
  for select to authenticated
  using (public.current_user_role() = 'employee');

alter table public.orders enable row level security;
drop policy if exists "allowed users read orders" on public.orders;
create policy "allowed users read orders" on public.orders
  for select to authenticated
  using (public.current_user_role() is not null);
grant select on public.orders to authenticated;

commit;
