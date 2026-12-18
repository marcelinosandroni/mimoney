# Phase 1 — Domain + database (CLOSED 2026-12-18)

Status: ✅ closed · 11/11 tasks · commits `ba79f55..e779286`

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-1.1 | Fixtures in `tests/fixtures/financeiro/` + `SHA256SUMS` + guard test (no `~/financeiro` reference) | `ba79f55` `bfb275f` `cbf6e23` |
| TASK-1.2 | Core migrations: `accounts`, `categories`, `transactions`, `bills`, `import_batches`, `payroll_settings`, `payroll_runs`; money `bigint` cents | `5ea1b22` `628d7d8` |
| TASK-1.3 | Transfers schema: `transfers` + `transactions.transfer_id` + two-leg constraints | `81e8f0c` |
| TASK-1.4 | RLS on every table, owner policies, allowlist, grants; anon reads 0 rows | `b31fcca` |
| TASK-1.5 | `lib/domain/realized.ts` — 10.247,00 / 8.129,49 / 2.117,51 / 110 entries | `bc1fe5f` |
| TASK-1.6 | `lib/domain/refunds.ts` — pairing, paired netting, pending refunds (609,45 / 429,45 / 180,00) | `80cc948` `88f0632` |
| TASK-1.7 | `lib/domain/balance.ts` — 1.892,56 (cash 1.891,17 + C6 1,39); POD 26,81 outside | `60eddf6` |
| TASK-1.8 | `lib/domain/transfers.ts` — neutral two-leg pairs (CDB apply/redeem, cash↔C6) | `ce001ad` `9a191ce` |
| TASK-1.9 | `lib/domain/forecast.ts` — 7.915,49; scenarios arroz −60/−100 | `3f4b406` |
| TASK-1.10 | `lib/domain/payroll.ts` — 2026 INSS/IRRF tables → 2.422,93 | `40f932b` |
| TASK-1.11 | Shared zod schemas + `bills.ts` parser (37 items from `contas.csv`) | `e779286` |

## Exit criteria

- [x] Every task `[x]` with unit evidence
- [x] Golden numbers reproduced from the copied fixtures
- [x] Migrations applied clean (local + remote) and RLS verified (`scripts/check-rls.sh`)
- [x] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` green
- [x] Phase archived (`SDD/specs/history/phases/phase-1-domain-database.md`)
