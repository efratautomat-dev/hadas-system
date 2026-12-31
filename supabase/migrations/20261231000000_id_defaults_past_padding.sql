-- Ids past their padding (31.12.2026).
--
-- lpad(x, 3, '0') also CUTS: lpad('1000', 3, '0') is '100'. From the 1000th invoice
-- on, new rows took the id of an old one, the primary key refused them, and ingest
-- read the refusal as "already on file". to_char(…, 'FM999999000') pads to the same
-- width and never cuts. Same rule on every table that pads its id.
-- Existing rows are not touched. The first two were run by hand on 31.12.2026.
begin;
alter table public.invoices alter column id
  set default 'INV-' || to_char(now(), 'YYYY') || '-' || to_char(nextval('invoices_seq'), 'FM999999000');
alter table public.suppliers alter column id
  set default 'SUP-' || to_char(nextval('suppliers_seq'), 'FM999999000');
alter table public.payments alter column id
  set default 'PAY-' || to_char(nextval('payments_seq'), 'FM9999990000');
alter table public.returns alter column id
  set default 'RET-' || to_char(nextval('returns_seq'), 'FM9999990000');
alter table public.delivery_notes alter column id
  set default 'DN-' || to_char(nextval('delivery_notes_seq'), 'FM9999990000');
alter table public.vendor_statements alter column id
  set default 'STMT-' || to_char(nextval('statements_seq'), 'FM9999990000');
alter table public.orders alter column id
  set default 'ORD-' || to_char(nextval('orders_seq'), 'FM9999990000');
commit;
