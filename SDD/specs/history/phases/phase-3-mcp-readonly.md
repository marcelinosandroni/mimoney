# Phase 3 — MCP read-only (MVP) (CLOSED 2026-12-18)

Status: ✅ closed · 6/6 tasks · commits `fa90472..6b32516`

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-3.1 | `mcp_tokens` + CLI `pnpm mcp:token create|list|revoke` (sha256-only, `mm_` prefix) | `fa90472` |
| TASK-3.2 | `/api/mcp` Streamable HTTP + Bearer + scope check (401/403) | `0bc9096` |
| TASK-3.3 | 5 read tools over `lib/domain`: `get_balance`, `list_transactions`, `get_realized`, `get_forecast`, `list_bills` | `69f750d` |
| TASK-3.4 | stdio `pnpm mcp` + `pnpm mcp:smoke` (initialize → tools/list → get_balance 189256) | `075fa0c` |
| TASK-3.5 | `audit_log` per call (sanitized params, `result_summary`, token, duration, ok) | `734603d` `6b32516` |
| TASK-3.6 | `mcp_servers.mimoney` registered in `~/.hermes/profiles/dev/config.yaml`; real `get_balance` → 189256 | out-of-repo config (verified by real `tool_call`) |

## Exit criteria

- [x] `tools/list` returns exactly the 5 read tools for a `read` token
- [x] `tools/call get_balance` → 1892.56 (R$ 1.892,56)
- [x] 401 without Bearer, 403 for insufficient scope, revoked token → 401
- [x] One `audit_log` row per call, no secrets/CSV in summaries
- [x] Phase archived (`SDD/specs/history/phases/phase-3-mcp-readonly.md`)
