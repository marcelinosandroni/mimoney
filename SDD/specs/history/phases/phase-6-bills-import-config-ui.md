# Phase 6 — Bills, import, config UI (CLOSED 2026-12-18)

Status: ✅ closed · 4/4 tasks · commits `5b69172..605546c`

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-6.1 | `/contas`: bills by status/priority + "outside cash" panel (never in KPIs) | `5b69172` |
| TASK-6.2 | Pay/receive creates one transaction + next monthly occurrence | `8c0a1fb` |
| TASK-6.3 | `/importar`: upload → preview → dedupe → batch report; §3.14 reconciliation | `7dfdb32` |
| TASK-6.4 | `/config`: accounts, categories, MCP tokens (create/revoke) + docs for the 14 tools | `605546c` |

## Exit criteria

- [x] E2E lists the 37 bills; outside-cash items never enter the KPI
- [x] E2E marks a bill paid → single transaction + next due date
- [x] E2E re-imports a fixture → 0 inserted, N duplicates, visible report
- [x] E2E creates and revokes a token; next call → 401
- [x] Phase archived (`SDD/specs/history/phases/phase-6-bills-import-config-ui.md`)
