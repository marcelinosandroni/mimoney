# Phase 4 — MCP write (CLOSED 2026-12-18)

Status: ✅ closed · 5/5 tasks · commits `a6be966..2ac6312`

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-4.1 | Write infra: scope, `idempotency_key` (8..128), `mcp_idempotency`, `dry_run`, HTTP 400 `-32602` / 409 `-32009` | `a6be966` `46dd4e1` |
| TASK-4.2 | `create_transaction`, `update_transaction`, `delete_transaction` (+ unit + local Postgres integration) | `8922644` `5f33a21` |
| TASK-4.3 | `upsert_bill`, `mark_bill_paid` (deterministic `bill:<id>:<YYYY-MM>`), `link_refund` | `f294660` `a0cc824` |
| TASK-4.4 | `create_transfer` — atomic 2-leg pair via RPC, neutral in realized | `2ac6312` |
| TASK-4.5 | `import_extrato` (dedupe + dry-run preview) and `compute_payroll` (→ 242293) | `abd5713` |

## Exit criteria

- [x] Retry with same key replays the result, no duplicates; different payload → 409
- [x] `read` token → 403; `dry_run` persists 0 rows
- [x] `create_transaction` moves `get_balance`; `delete_transaction` reverts it
- [x] `create_transfer` leaves `get_realized` unchanged and redistributes balances
- [x] Phase archived (`SDD/specs/history/phases/phase-4-mcp-write.md`)
