-- ════════════════════════════════════════════════════════════════════════════════
-- delivery_note_invoices — how a link was made, and her approval (05.11 §35, step ג)
--
--   matched_by   'manual' — a person chose the pair (PUT /delivery-notes/:id/link)
--                'auto'   — the matching job (POST /matching/run, invoices-ingest)
--                NULL     — made before this column existed
--   approved_at / approved_by
--                NULL = "סגורה · ממתינה לאישור". A person's own link is approved at
--                once; an automatic one waits for her unless app_settings
--                `dn_match_mode` = 'auto'. approved_by is the JWT email, or
--                'אוטומטי' for the job in absolute mode.
--
-- ⚠️ `useDeliveryLinks` SELECTs these three columns — push this migration BEFORE
--    the frontend, or the link table reads as an error and every delivery shows open.
--
-- Backfill: every link that already exists counts as APPROVED — the same call
-- 20260823000000 made for invoices.ledger_approved_at. Without it, every delivery
-- ever linked turns "ממתינה לאישור" the day this ships, and the list that exists to
-- show what needs her is buried under years of settled history.
-- ════════════════════════════════════════════════════════════════════════════════
begin;

alter table public.delivery_note_invoices
  add column if not exists matched_by  text,
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by text;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'delivery_note_invoices_matched_by_check') then
    alter table public.delivery_note_invoices drop constraint delivery_note_invoices_matched_by_check;
  end if;
  alter table public.delivery_note_invoices
    add constraint delivery_note_invoices_matched_by_check
    check (matched_by is null or matched_by in ('manual', 'auto'));
end $$;

update public.delivery_note_invoices
   set approved_at = coalesce(created_at, now()),
       approved_by = 'migration:20261125030000'
 where approved_at is null;

-- "Waiting for her" is the read the lists make.
create index if not exists delivery_note_invoices_pending_idx
  on public.delivery_note_invoices (delivery_note_id) where approved_at is null;

commit;
