# Phase 2 — Realized + dashboard (CLOSED 2026-12-18)

Status: ✅ closed · 6/6 tasks · commits `500a0a5..d2ec6f1`

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-2.1 | Caixa/Alelo CSV parsers + `external_hash` sha256 dedupe (2nd import inserts 0) | `500a0a5` |
| TASK-2.2 | `pnpm import:fixtures` idempotent seed + `import_batches` + golden assertions + galinhas reconciliation (§3.14) | `1702b31` |
| TASK-2.3 | `/login` single-user magic link + allowlist + route protection | `d8fd988` `261a256` |
| TASK-2.4 | `/` dashboard: KPIs, daily series, category bars with the golden numbers | `4cde146` `3a521da` |
| TASK-2.5 | `/lancamentos`: paginated list, filters, CRUD via Server Actions | `e9c6216` `bf946b0` |
| TASK-2.6 | Refund badges (paired/unpaired/voided) + transfer badge; KPIs ignore transfers | `0feca16` `d2ec6f1` |

## Exit criteria

- [x] Every task `[x]` with E2E/unit evidence
- [x] Dashboard shows 1.892,56 / 10.247,00 / 8.129,49 / 2.117,51 after login
- [x] E2E CRUD, paired refund and neutral transfer green
- [x] Phase archived (`SDD/specs/history/phases/phase-2-realized-dashboard.md`)
