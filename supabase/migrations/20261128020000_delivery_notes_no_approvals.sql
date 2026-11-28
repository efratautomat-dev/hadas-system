-- ═══ Delivery notes: no approvals (owner, 28.11.2026) ═════════════════════════
--
-- DRAFT — not applied. Part of the 28.11 status cleanup (spec/STATUS.md).
--
-- Both approvals are gone: the manager's "אשר התאמה" on a delivery-note ↔ invoice
-- link (05.11 §35: dn_match_mode / dn_hide_pending / approved_at) and the
-- employee's "אישור — הכנס לכרטסת" (stage `awaiting_approval`, gated by
-- invoices.ledger_approved_at). A link is FINAL, whoever made it; a mistake is
-- undone with "ביטול קישור".
--
-- Order of release: this runs together with (or after) 20261125030000, which
-- adds `matched_by` — the frontend still selects that one. It no longer selects
-- approved_at / approved_by, so dropping them here is safe once the new
-- frontend is out; dropping them BEFORE would break the old frontend's read.
--
-- invoices.ledger_approved_at / _by stay as columns (history); nothing reads
-- them for a decision any more.

begin;

-- 1. Every note waiting for an approval is closed — it holds its invoice.
update public.delivery_notes
   set stage = 'in_ledger', status = 'archived'
 where stage = 'awaiting_approval';

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'delivery_notes_stage_check') then
    alter table public.delivery_notes drop constraint delivery_notes_stage_check;
    alter table public.delivery_notes
      add constraint delivery_notes_stage_check
      check (stage in ('awaiting_goods', 'awaiting_invoice', 'in_ledger'));
  end if;
end $$;

-- 2. The link-approval columns and their index go.
drop index if exists public.delivery_note_invoices_pending_idx;
alter table public.delivery_note_invoices
  drop column if exists approved_at,
  drop column if exists approved_by;

-- 3. The two switches nothing reads any more.
delete from public.app_settings where key in ('dn_match_mode', 'dn_hide_pending');

commit;
