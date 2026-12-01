-- ════════════════════════════════════════════════════════════════════════════════
-- record_notes — a note THREAD on one record (05.11 §6, step ג)
--
-- One row = one person's line under one record: the employee's remark on an
-- order, the owner's answer under it. Read by `useRecordNotes` and by the
-- supplier notes panel (`noteSources` key 'thread'), which selects
--   id, supplier_id, record_type, record_id, body, author_name, author_email, created_at
--
-- Written ONLY by hadas-api (`POST /record-notes`):
--   · supplier_id is set by the SERVER from the record itself — never from the body;
--   · author_email / author_name come from the verified JWT — never from the body.
-- There is no client INSERT / UPDATE / DELETE policy, on purpose. A thread line is
-- not edited or deleted in this round; the next word is another line.
--
-- No FK on supplier_id (the ledger_marks / note_handled precedent): merge_suppliers()
-- removes the merged-away card, and an FK would either block the merge or cascade
-- the conversation away with it. record_id is polymorphic (record_type says which
-- table), so it cannot carry an FK either.
--
-- Who reads what:
--   manager  — every thread.
--   employee — every thread too, on every record type (owner, 25.11): payments
--              and statements included. The THREAD is words; what stays hidden
--              is the record's amounts, which are not in this table. The UI names
--              a payment/statement record to her by label only (no link, no figure
--              — `noteSources` refFor / openFor).
-- ════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.record_notes (
  id           uuid        not null default gen_random_uuid(),
  supplier_id  text,
  record_type  text        not null,
  record_id    text        not null,
  body         text        not null,
  author_email text,
  author_name  text,
  created_at   timestamptz not null default now(),
  constraint record_notes_pkey primary key (id),
  constraint record_notes_type_check
    check (record_type in ('invoice', 'delivery_note', 'payment', 'return', 'order', 'statement')),
  -- Same cap the API applies (RECORD_NOTE_MAX = 2000): a note, not a pasted e-mail.
  constraint record_notes_body_check
    check (char_length(btrim(body)) between 1 and 2000)
);

comment on table public.record_notes is
  'Note threads on single records. supplier_id derived server-side from the record; '
  'author from the JWT. Written only by hadas-api.';

create index if not exists record_notes_record_idx
  on public.record_notes (record_type, record_id, created_at);
create index if not exists record_notes_supplier_idx
  on public.record_notes (supplier_id, created_at);

alter table public.record_notes enable row level security;

drop policy if exists "managers read record notes" on public.record_notes;
create policy "managers read record notes" on public.record_notes
  for select to authenticated
  using (public.current_user_role() = 'manager');

drop policy if exists "employees read record notes on their records" on public.record_notes;
drop policy if exists "employees read record notes" on public.record_notes;
create policy "employees read record notes" on public.record_notes
  for select to authenticated
  using (public.current_user_role() = 'employee');

grant select on public.record_notes to authenticated;

commit;
