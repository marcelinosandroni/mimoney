# Dogfood — exploratory QA (TASK-7.3)

Date: 2026-12-18 · Target: production <https://mimoney-orcin.vercel.app>
(commit `2ac6312` tree, deploy `dpl_9TJV3PWRABzpUSiFyk9inuMs22gM`) ·
Owner: dev (handoff pass, TASK-7.4)

## Method

Black-box walkthrough of production: auth/route protection, `/api/health`, MCP
transport auth and error paths, MCP tool listing per scope, `get_balance`
golden read, plus cross-check against the automated evidence already in the repo
(`docs/visual-qa.md`, `docs/evidence/visual-qa/report.json`, Playwright specs
`tests/e2e/*`, Vitest suite). No test data was written to production.

## Checks (all against production)

| # | Check | Command / request | Observed | Verdict |
| --- | --- | --- | --- | --- |
| 1 | Health probe | `GET /api/health` | `200 {"db":"ok"}` | ✅ |
| 2 | Dashboard reachable | `GET /` | `200` (redirects to `/login` when unauthenticated) | ✅ |
| 3 | Login screen | `GET /login` | `200` | ✅ |
| 4 | Protected route | `GET /lancamentos` | `307` → `/login?next=%2Flancamentos` | ✅ |
| 5 | Protected route | `GET /config` | `307` → `/login?next=%2Fconfig` | ✅ |
| 6 | MCP without token | `POST /api/mcp` (no `Authorization`) | `401 {"error":"unauthorized"}` | ✅ |
| 7 | MCP `GET` with valid read token | `GET /api/mcp` | `405` `{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Method not allowed."}}` | ✅ |
| 8 | MCP `DELETE` with valid read token | `DELETE /api/mcp` | `405` (same body) | ✅ |
| 9 | Read token `tools/list` | `tools/list` with scope `read` | 5 tools: `get_balance`, `list_transactions`, `get_realized`, `get_forecast`, `list_bills` | ✅ |
| 10 | Write token `tools/list` | `tools/list` with scope `write` (temp token created and revoked at 11:18) | 14 tools (+ `create_transaction`, `update_transaction`, `delete_transaction`, `upsert_bill`, `mark_bill_paid`, `link_refund`, `create_transfer`, `import_extrato`, `compute_payroll`) | ✅ |
| 11 | Scope enforcement | read token → `tools/call create_transaction` | `403` `{"code":-32003,"message":"Forbidden: token scope 'read' cannot call write tool 'create_transaction'"}` | ✅ |
| 12 | Golden read | `tools/call get_balance {"date":"2026-12-18"}` | `availableCents: 189256` (R$ 1.892,56) = Caixa 189117 (R$ 1.891,17) + C6 139 (R$ 1,39) + CDB 0; cards outside available (POD 2681, Cartão antigo 1288) | ✅ |
| 13 | `tools/list` scope filter | read token | never lists the 9 write tools (design: filter by token scope, not a global list) | ✅ |
| 14 | Automated gate | `pnpm lint && pnpm typecheck && pnpm test && pnpm build` | lint 0 · typecheck 0 · test 0 (**485 passed, 23 skipped**, 34 files) · build 0 | ✅ |
| 15 | Visual QA | `docs/evidence/visual-qa/report.json` (14 route×viewport shots, 390/1440) | 0 off-token colours, 0 overflow, 0 console errors, 0 pending findings | ✅ |

## Bugs / gaps found and fixed

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 1 | `/previsao` had no automated E2E golden proof (7.915,49 + arroz toggle 7.815,49 + VA/POD cards) | P1 (coverage) | `tests/e2e/previsao.spec.ts` — `a954d09` |
| 2 | `/salario` had no automated E2E proof (2.422,93 + `payroll_runs` detail persisted) | P1 (coverage) | `tests/e2e/salario.spec.ts` — `d568b9c` (pitfall: two `role="status"` nodes on the page; selectors must scope) |
| 3 | `/contas` had no automated E2E proof (37 bills, outside-cash items isolated from KPIs) | P1 (coverage) | `tests/e2e/contas.spec.ts` — `e51bb8f` |
| 4 | Matrix pass: wordmark/typography alignment and contrast nits across routes | P2 (visual) | `a93b9d6` `f85f6c0` `1b4c361`; `docs/visual-qa.md` 14/14 clean |

No P0 was found in production. No known open P0/P1 at release.

## Pending / out of scope

- **Custom domain** — owner decision (`mimoney.vercel.app` is third-party;
  `mimoney.com.br` and `mimoney.app` are taken). Candidates: `mimoney.com`,
  `mimoney.io`, `mimoney.finance`, `usemimoney.com.br`. `NEXT_PUBLIC_SITE_URL`
  is the only switch.
- Local Supabase integration tests (`tests/integration/mcp-*.test.ts`) skip
  without `LOCAL_*` env (expected; CI uses secrets).
- Observed but by design: a write tool called with a **read** token returns 403
  before envelope validation (scope is checked first), and `GET /api/mcp`
  without a token returns 401 (auth before method). Documented in `README.md`
  error table.
