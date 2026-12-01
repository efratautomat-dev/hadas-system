-- ═══ Supplier orders: no partial arrival (owner, 28.11.2026) ══════════════════
--
-- DRAFT — not applied. Part of the 28.11 status cleanup (spec/STATUS.md).
--
-- "הגיעה חלקית" is gone: an order arrived or it did not, and what was missing is
-- written on the order's note. `order_partial` rows (the arrived half of an old
-- split) are arrived orders, so they become `order_arrived` with their date kept.
-- The check constraint then stops the value from coming back.
--
-- "ביטול הגעה" (PUT /orders/:id/unarrive) needs no column: it returns the row to
-- `order_waiting` and clears `arrived_at`.

-- One transaction (review 01.12, small 11): a failure half-way leaves nothing half-done.
begin;

update public.orders set status = 'order_arrived' where status = 'order_partial';

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'orders_status_check') then
    alter table public.orders drop constraint orders_status_check;
  end if;
  alter table public.orders
    add constraint orders_status_check
    check (status in ('order_waiting', 'order_arrived'));
end $$;

commit;
