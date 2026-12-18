-- TASK-3.1 — MCP bearer tokens (`mcp_tokens`).
--
-- Security model (plan §4.1 / §4.3 / §6.2):
--   * Only the sha256 hex digest of the clear token is stored (`token_hash`).
--     The clear token is shown once by `pnpm mcp:token create` and never
--     persisted; `token_hash` is unique and constrained to 64 lowercase hex.
--   * `scope` limits what a token can call: `read` -> read tools only,
--     `write` -> read + write tools, `admin` -> reserved for rotation/audit
--     (no MCP admin tools in this version). `write` includes `read`.
--   * `revoked_at` null = active; revoking sets the timestamp (never deletes).
--   * RLS: owner-only (`owner_id = auth.uid() and public.is_owner()`);
--     service_role (CLI + server routes) bypasses RLS.
--   * `public.mcp_owner_id()` is a service_role-only helper so the CLI can
--     attribute a token to the single allowlisted owner without handling
--     auth.users directly.

create table public.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  scope text not null check (scope in ('read', 'write', 'admin')),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);

create index mcp_tokens_owner_id_idx on public.mcp_tokens (owner_id);
create index mcp_tokens_owner_active_idx on public.mcp_tokens (owner_id) where revoked_at is null;
-- Active token names are unique per owner; a revoked name may be reused.
create unique index mcp_tokens_owner_name_active_idx
  on public.mcp_tokens (owner_id, name) where revoked_at is null;

alter table public.mcp_tokens enable row level security;
alter table public.mcp_tokens force row level security;

drop trigger if exists mcp_tokens_enforce_owner_id on public.mcp_tokens;
create trigger mcp_tokens_enforce_owner_id
  before insert or update on public.mcp_tokens
  for each row execute function public.enforce_owner_id();

drop policy if exists mcp_tokens_owner_all on public.mcp_tokens;
create policy mcp_tokens_owner_all on public.mcp_tokens
  for all to authenticated
  using (owner_id = auth.uid() and public.is_owner())
  with check (owner_id = auth.uid() and public.is_owner());

revoke all on public.mcp_tokens from public, anon;
grant select, insert, update, delete on public.mcp_tokens to authenticated;
grant all on public.mcp_tokens to service_role;

-- ---------------------------------------------------------------- owner helper
-- Resolves the single allowlisted owner (allowed_emails) to its auth.users id
-- so the CLI can insert with service_role (where auth.uid() is null). Reads
-- auth.users as definer, exposes only the uuid, and is callable by
-- service_role only (never anon/authenticated).
create or replace function public.mcp_owner_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.id
  from auth.users u
  join public.allowed_emails ae on ae.email = lower(btrim(u.email))
  order by ae.created_at asc, u.created_at asc
  limit 1;
$$;

revoke all on function public.mcp_owner_id() from public, anon, authenticated;
grant execute on function public.mcp_owner_id() to service_role;
