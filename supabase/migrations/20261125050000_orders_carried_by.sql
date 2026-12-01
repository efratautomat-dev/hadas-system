-- ════════════════════════════════════════════════════════════════════════════════
-- orders.carried_by — which supplier order a customer's item rides on (step ג)
--
-- When the manager opens an order and ticks the waiting customer orders of that
-- supplier (`joined_order_ids`), each ticked customer order becomes
-- `customer_ordered` AND points at the order carrying it. It then stops showing as
-- an order of its own and ARRIVES with the carrying one (markOrderArrived, and the
-- counter adopting the order's row in POST /delivery-notes).
--
-- No money; read by everyone through "allowed users read orders" (20260823000000).
-- ON DELETE SET NULL: a carrying order that is removed leaves its riders standing
-- on their own again rather than pointing at nothing.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

alter table public.orders
  add column if not exists carried_by text references public.orders(id) on delete set null;

comment on column public.orders.carried_by is
  'The supplier order this customer order rides on. Set by POST /orders (joined_order_ids); '
  'the rider arrives with it.';

create index if not exists orders_carried_by_idx
  on public.orders (carried_by) where carried_by is not null;

commit;
