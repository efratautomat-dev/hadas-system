-- ============================================================================
-- Integration keys, and which key opened an order (03.12.2026)
-- ----------------------------------------------------------------------------
-- One key per connected system. Only the SHA-256 of a key is stored; the key
-- itself is shown once, when hadas-api makes it. Revoked, never deleted.
--
-- No client reads this table: RLS on, no policies, grants revoked. The API
-- screen goes through hadas-api (GET/POST /api-keys), which is manager-only.
-- ============================================================================
begin;

create table if not exists public.api_keys (
  id            uuid        not null default gen_random_uuid(),
  name          text        not null,
  key_hash      text        not null,
  prefix        text        not null,
  scopes        text[]      not null,
  created_by    text,
  created_at    timestamptz not null default now(),
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  window_start  timestamptz,
  window_count  integer     not null default 0,
  constraint api_keys_pkey primary key (id),
  constraint api_keys_hash_key unique (key_hash)
);

-- Two ACTIVE keys with one name would make "created by <name>" ambiguous.
create unique index if not exists api_keys_active_name_idx
  on public.api_keys (lower(name)) where revoked_at is null;

alter table public.api_keys enable row level security;
revoke all on public.api_keys from anon, authenticated;
grant select, insert, update on public.api_keys to service_role;

-- Find the key and count this request in ONE statement: the row lock is what
-- makes the per-minute limit hold when requests arrive together.
create or replace function public.use_api_key(p_hash text)
returns table (id uuid, name text, scopes text[], requests integer)
language sql
set search_path = public
as $$
  update public.api_keys k set
    last_used_at = now(),
    window_count = case when k.window_start > now() - interval '1 minute' then k.window_count + 1 else 1 end,
    window_start = case when k.window_start > now() - interval '1 minute' then k.window_start else now() end
  where k.key_hash = p_hash and k.revoked_at is null
  returning k.id, k.name, k.scopes, k.window_count;
$$;
revoke execute on function public.use_api_key(text) from public, anon, authenticated;
grant execute on function public.use_api_key(text) to service_role;

-- The name is copied, not joined: the board is read by employees, who cannot
-- read api_keys, and an order keeps saying who made it after a key is revoked.
alter table public.orders
  add column if not exists intake_source text,
  add column if not exists api_key_name  text,
  add column if not exists api_request_hash text;
alter table public.orders drop constraint if exists orders_intake_source_check;
alter table public.orders add constraint orders_intake_source_check
  check (intake_source is null or intake_source = 'api');

-- One order per Idempotency-Key. The index, not a lookup, is what stops a retry
-- that arrives while the first request is still running.
create unique index if not exists orders_api_request_hash_idx on public.orders (api_request_hash);

commit;
