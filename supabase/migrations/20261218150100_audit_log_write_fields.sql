-- TASK-4.1 — write context on the MCP audit trail (plan §6.2).
--
-- `audit_log` now also records, for every MCP call:
--   * `dry_run` (boolean, default false): true when the call was a preview
--     with no persisted side effects.
--   * `idempotency_key` (text, nullable): the key supplied on write calls,
--     summarized by `sanitizeIdempotencyKey()` in `src/lib/mcp/audit.ts`
--     (bearer/mm_ tokens scrubbed, truncated to 128 chars). It is NOT a
--     secret; params_summary still redacts the generic `*key*` pattern, so
--     this dedicated column carries the non-secret retry identifier.

alter table public.audit_log
  add column if not exists dry_run boolean not null default false,
  add column if not exists idempotency_key text;

comment on column public.audit_log.dry_run is
  'True when the MCP call was a dry_run (validated/preview only, nothing persisted).';
comment on column public.audit_log.idempotency_key is
  'Sanitized idempotency_key of a write call (scrubbed + truncated to 128 chars), nullable.';
