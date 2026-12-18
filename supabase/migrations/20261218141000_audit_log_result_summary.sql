-- TASK-3.5 — `result_summary` on `audit_log` (plan §6.2).
--
-- The dispatcher wrapper records one row per MCP tool call with the sanitized
-- params AND a small summary of the result: `result_summary` (jsonb, default
-- '{}'). The value is produced by `summarizeResult()` in
-- `src/lib/mcp/audit.ts`: secrets redacted, `csv_base64` dropped, strings
-- truncated to 200 chars, arrays capped at 20 items and payloads over 1500
-- chars reduced to their shape (`[OMITTED n chars]` / `[OMITTED n items]`).
-- Failed calls keep `{}` here and carry the message in `error`.

alter table public.audit_log
  add column if not exists result_summary jsonb not null default '{}'::jsonb;

comment on column public.audit_log.result_summary is
  'Sanitized summary of the tool result (never secrets or raw CSV); {} on failure.';
