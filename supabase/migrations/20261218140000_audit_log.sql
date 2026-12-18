-- TASK-3.5 — MCP call audit trail (`audit_log`).
--
-- Every MCP tool call (read or write, success or failure) appends exactly ONE
-- row here through the dispatcher wrapper (`src/lib/mcp/audit*.ts`).
--
-- Privacy contract (plan §4.1 / §4.3 / §6.2):
--   * `params` holds a SUMMARIZED payload (sanitizer): strings truncated to
--     200 chars, credential-like keys (token/secret/key/password/authorization)
--     redacted, `csv_base64` dropped and large `content` omitted. The clear
--     bearer token, token hash and raw CSV are never written.
--   * `token_id` references `mcp_tokens` (set null if the token is deleted);
--     `token_name` and `scope` are a snapshot of the token at call time.
--   * `ok` false + `error` carries the tool/domain error message (also
--     sanitized/truncated); `duration_ms` is the handler wall time.
--   * Append-only from the app's point of view: only `service_role` writes
--     (MCP route handler / stdio dispatcher). `authenticated` may only SELECT
--     its own rows via RLS; `anon` has no privilege and no policy.
--   * RLS enabled + forced, owner_id default auth.uid() + immutability trigger
--     (`public.enforce_owner_id()`), same posture as every other table.

create table public.audit_log (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  token_id uuid references public.mcp_tokens (id) on delete set null,
  token_name text,
  scope text check (scope is null or scope in ('read', 'write', 'admin')),
  tool text not null check (length(btrim(tool)) > 0),
  params jsonb not null default '{}'::jsonb,
  ok boolean not null,
  error text,
  duration_ms integer not null default 0 check (duration_ms >= 0),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade
);

create index audit_log_owner_ts_idx on public.audit_log (owner_id, ts desc);
create index audit_log_token_id_idx on public.audit_log (token_id);
create index audit_log_tool_ts_idx on public.audit_log (tool, ts desc);

alter table public.audit_log enable row level security;
alter table public.audit_log force row level security;

drop trigger if exists audit_log_enforce_owner_id on public.audit_log;
create trigger audit_log_enforce_owner_id
  before insert or update on public.audit_log
  for each row execute function public.enforce_owner_id();

-- Owner reads its own audit rows (for /config + CLI inspection); no write
-- policy exists for authenticated/anon, so the log cannot be tampered with.
drop policy if exists audit_log_owner_select on public.audit_log;
create policy audit_log_owner_select on public.audit_log
  for select to authenticated
  using (owner_id = auth.uid() and public.is_owner());

revoke all on public.audit_log from public, anon, authenticated;
grant select on public.audit_log to authenticated;
grant all on public.audit_log to service_role;
grant usage, select on sequence public.audit_log_id_seq to service_role;
