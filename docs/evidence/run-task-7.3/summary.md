# TASK-7.3 — dogfood evidence (production)

- Date: 2026-12-18
- Production URL: https://mimoney-orcin.vercel.app
- Deployed code commit: `517627d` (`fix(lancamentos): clampa página fora do intervalo e valida categoria (TASK-7.3)`)
- Vercel deployment: `dpl_9KvZAHTSYam6E52A7SF8jHHUZqeY` (`https://mimoney-fnpdekime-marcelinosandronis-projects.vercel.app`, aliased to production)
- Previous production deploy (TASK-7.2): `dpl_284zw2eJAYa7g1zGbDgUB8NLVgos` / `254f4b9`

## Gate (local, Node 22.24.0 / pnpm 12.15.0)

`pnpm lint && pnpm typecheck && pnpm test && pnpm build` → exit 0
(lint 0, typecheck 0, test 485 passed / 23 skipped / 34 files, build 0).

Targeted Playwright regression:
- `tests/e2e/lancamentos.spec.ts` (new cases: "página fora do intervalo…" and "bloqueia edição de perna de transferência e categoria incoerente…") → 2 passed
- `tests/e2e/design.spec.ts` → 11 passed

## Production probe (post-deploy)

Full JSON: `prod-probe.json` (same directory).

- `/api/health` → `200 {"db":"ok"}`; anonymous `/lancamentos` → `307 /login?next=%2Flancamentos`
- Real magic-link login → `/` `200`; post-login routes `/`, `/lancamentos`, `/previsao`, `/salario`, `/contas`, `/importar`, `/config` → 7/7 `200` with expected `h1`
- `/lancamentos?page=999` → `200` `Lançamentos`, `PÁGINA 6 DE 6`, 14 rows (139 total)
- `/lancamentos?limit=100&page=3` → `200` `PÁGINA 2 DE 2`, 39 rows
- transfer-leg edit URL → alert present, edit heading absent, create heading present
- category mismatch (`in` + comida `out`) → `A categoria é de saída e não bate com a direção do lançamento.` + 0 rows inserted (txDelta 0)
- invalid amount (`0,00`) on `/lancamentos` and `abc` on `/contas` → field errors, bill remained `aberto` / `paid_transaction_id=null`
- import previews: Caixa `0 novas · 70 duplicadas`; Alelo `0 novas · 66 duplicadas`; 0 batches / 0 tx persisted
- `/salario` latest `Líquido 11/2026 · R$ 2.422,93`; invalid gross/vale rejected, 0 payroll runs added
- `/previsao`: `R$ 7.915,49` → arroz `R$ 7.815,49` → advogado `R$ 6.315,49`
- `/config`: token name validation; created read + write tokens (hash is SHA-256), cleaned up; read token lists 5 read tools, write 14
- MCP: no auth `401`; read token `tools/list` 5 read tools; read→write `403`; missing `idempotency_key` `400`; `get_balance 2026-12-18` = `availableCents 189256` (R$ 1.892,56); write `dry_run` `200` + txDelta 0; revoked token → `401`; `GET /api/mcp` → `405`
- final probe: `consoleErrors: []`, zero HTTP responses `>= 400`

## Notes

- Temporary MCP tokens (`dogfood-final-read-*`, `dogfood-final-write-*`) were revoked/deleted; no test transaction or bill was persisted; mismatch payload was rejected before insert.
- Prod route captures `prod-*.png` in this directory were taken during the exploratory pass (pre-fix UI); only the page-999 error path, transfer-leg edit alert and server-side category rejection changed in `517627d`.
- Pending: P2 UX only (category select still lists both directions and relies on server rejection); no open P0/P1.
