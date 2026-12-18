-- TASK-4.1 — MCP write idempotency (`mcp_idempotency`) + audit_log.dry_run.
--
-- Plan §6.2 contract:
--   * Every write tool call carries an `idempotency_key` (required string,
--     8..128 chars after trim). The key is scoped per (owner, tool).
--   * First call CLAIMS the key (row `status = 'pending'`), executes the
--     domain write, then stores the exact CallToolResult (`status = 'done'`,
--     `result` jsonb). A retry with the same key + same payload replays the
--     stored result without executing the write again.
--   * Same key with a different payload (different `request_hash`, sha256 of
--     the canonical JSON args) is a 409 Conflict — checked both in the HTTP
--     preflight and in the tool wrapper.
--   * Failed tool calls release the claim (row deleted), so a fixed retry can
--     reuse the key; only successful results are stored.
--   * `dry_run: true` NEVER touches this table (no claim, no row).
--   * `audit_log.dry_run` records whether the call was a dry run (plan §6.2:
--     "audit registra dry_run=true") while still writing one audit row.
--
-- Privacy/RLS posture matches `audit_log`: service_role writes only, the
-- authenticated owner may SELECT its own rows (RLS), anon has no privilege.

create table public.mcp_idempotency (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  token_id uuid references public.mcp_tokens (id) on delete set null,
  tool text not null check (length(btrim(tool)) > 0),
  idempotency_key text not null
    check (
      length(idempotency_key) between 8 and 128
      and btrim(idempotency_key) = idempotency_key
    ),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'done')),
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint mcp_idempotency_owner_tool_key_uniq unique (owner_id, tool, idempotency_key),
  constraint mcp_idempotency_result_status_chk check (
    (status = 'pending' and result is null and completed_at is null)
    or (status = 'done' and result is not null and completed_at is not null)
  )
);

create index mcp_idempotency_owner_created_idx
  on public.mcp_idempotency (owner_id, created_at desc);
create index mcp_idempotency_token_id_idx on public.mcp_idempotency (token_id);

alter table public.mcp_idempotency enable row level security;
alter table public.mcp_idempotency force row level security;

drop trigger if exists mcp_idempotency_enforce_owner_id on public.mcp_idempotency;
create trigger mcp_idempotency_enforce_owner_id
  before insert or update on public.mcp_idempotency
  for each row execute function public.enforce_owner_id();

-- Read-only for the owner (inspection/debug); writes go through service_role.
drop policy if exists mcp_idempotency_owner_select on public.mcp_idempotency;
create policy mcp_idempotency_owner_select on public.mcp_idempotency
  for select to authenticated
  using (owner_id = auth.uid() and public.is_owner());

revoke all on public.mcp_idempotency from public, anon, authenticated;
grant select on public.mcp_idempotency to authenticated;
grant all on public.mcp_idempotency to service_role;

-- Audit: mark dry-run calls explicitly (the value is also present in `params`
-- when the client sent `dry_run`, but the column is the queryable flag).
alter table public.audit_log
  add column if not exists dry_run boolean not null default false;
