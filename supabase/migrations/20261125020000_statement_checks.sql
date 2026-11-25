-- ════════════════════════════════════════════════════════════════════════════════
-- statement_checks — the manual "תואם" / "לא תואם" on a supplier (31.10, step ג)
--
-- Append-only history: every press is a row, and `statementState`
-- (src/lib/matching.ts) reads the LATEST per supplier. Her mark holds until a new
-- invoice or payment enters after it. The system never decides a match from the
-- amounts — this table holds a person's judgement and nothing else.
--
-- checked_by comes from the verified JWT. Written only by hadas-api
-- (`PUT /statement-checks`, manager-only). Read by managers only: it is a verdict
-- about the ledger, which is manager-only.
--
-- No FK on supplier_id (ledger_marks precedent — merge_suppliers()).
-- ════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.statement_checks (
  id          uuid        not null default gen_random_uuid(),
  supplier_id text        not null,
  status      text        not null,
  checked_at  timestamptz not null default now(),
  checked_by  text,
  constraint statement_checks_pkey primary key (id),
  constraint statement_checks_status_check check (status in ('match', 'mismatch'))
);

create index if not exists statement_checks_supplier_idx
  on public.statement_checks (supplier_id, checked_at desc);

alter table public.statement_checks enable row level security;

drop policy if exists "managers read statement checks" on public.statement_checks;
create policy "managers read statement checks" on public.statement_checks
  for select to authenticated
  using (public.current_user_role() = 'manager');

grant select on public.statement_checks to authenticated;

commit;
