# Dogfood — exploratory QA (TASK-7.3)

Date: 2026-12-18 · Target: production <https://mimoney-orcin.vercel.app>
(deployed commit `517627d`, deploy `dpl_9KvZAHTSYam6E52A7SF8jHHUZqeY`) ·
Owner: dev

## Method

Black-box walkthrough of production, authenticated with a real magic-link
session (Supabase service_role `generateLink`, no credential bypass): auth and
route protection, `/api/health`, every post-login route, CRUD/validation flows
on `/lancamentos` and `/contas`, import previews for the Caixa/Alelo fixtures,
`/salario` golden payroll, `/previsao` scenarios, `/config` token lifecycle,
and the MCP endpoint (Bearer auth, method/schema/scope errors, tools/list per
scope, golden `get_balance`, write `dry_run`, revoked token 401). Requests
were read-only or dry-run; temporary MCP tokens were revoked/deleted and no
test transaction/bill/batch was persisted (DB counts checked before/after).

## Checks (all against production)

| # | Check | Command / request | Observed | Verdict |
| --- | --- | --- | --- | --- |
| 1 | Health probe | `GET /api/health` | `200 {"db":"ok"}` | ✅ |
| 2 | Dashboard reachable | `GET /` | `200` (redirects to `/login` when unauthenticated) | ✅ |
| 3 | Login screen | `GET /login` | `200` | ✅ |
| 4 | Protected route | `GET /lancamentos` (anonymous) | `307` → `/login?next=%2Flancamentos` | ✅ |
| 5 | Post-login routes | `GET /`, `/lancamentos`, `/previsao`, `/salario`, `/contas`, `/importar`, `/config` | 7/7 `200`, expected `h1` on each | ✅ |
| 6 | MCP without token | `POST /api/mcp` (no `Authorization`) | `401 {"error":"unauthorized"}` | ✅ |
| 7 | MCP `GET` with valid read token | `GET /api/mcp` | `405` `Method not allowed.` | ✅ |
| 8 | MCP `DELETE` with valid read token | `DELETE /api/mcp` | `405` (same body) | ✅ |
| 9 | Read token `tools/list` | `tools/list` with scope `read` | 5 tools: `get_balance`, `list_transactions`, `get_realized`, `get_forecast`, `list_bills` | ✅ |
| 10 | Write token `tools/list` | `tools/list` with scope `write` (temp token, revoked/deleted) | 14 tools (+ the 9 write tools) | ✅ |
| 11 | Scope enforcement | read token → `tools/call create_transaction` | `403`, `Forbidden: token scope 'read' cannot call write tool 'create_transaction'` | ✅ |
| 12 | Golden read | `tools/call get_balance {"date":"2026-12-18"}` | `availableCents: 189256` (R$ 1.892,56) = Caixa 189117 + C6 139 + CDB 0; cards outside available | ✅ |
| 13 | Write schema guards | write token → `create_transaction` without `idempotency_key` | `400` invalid params (`idempotency_key` obrigatório) | ✅ |
| 14 | Write `dry_run` | write token → `create_transaction` valid payload, `dry_run:true` | `200`, preview transaction, **0 rows inserted** (before/after count) | ✅ |
| 15 | Token revoke | `/config` revoke → call MCP with revoked token | UI flashes revoke; next call `401 {"error":"unauthorized"}` | ✅ |
| 16 | Pagination clamp (limit 25) | `/lancamentos?page=999` | `200`, `h1 Lançamentos`, `PÁGINA 6 DE 6`, 14 rows (total 139) | ✅ |
| 17 | Pagination clamp (limit 100) | `/lancamentos?limit=100&page=3` | `200`, `PÁGINA 2 DE 2`, 39 rows | ✅ |
| 18 | Transfer leg edit | `/lancamentos?editar=<transfer leg id>` | alert "Perna de transferência não pode ser editada individualmente…", no edit form | ✅ |
| 19 | Category × direction | manual form: direction `in` + category `comida` (`out`) | field error "A categoria é de saída e não bate com a direção do lançamento.", `0` rows inserted | ✅ |
| 20 | Import previews | upload `extrato-2026-12.csv` (Caixa) and `extrato-2026-alelo.csv` (Alelo) | `0 novas · 70 duplicadas` and `0 novas · 66 duplicadas`; 0 batches / 0 transactions persisted | ✅ |
| 21 | Payroll + forecast + bill validation | `/salario` golden & invalid gross/vale; `/previsao` toggles; `/contas` pay `abc` | líquido `11/2026 · R$ 2.422,93`; forecast `7.915,49 → 7.815,49 → 6.315,49`; invalid bill amount leaves bill `aberto`, `paid_transaction_id=null`, 0 payroll runs/tx added | ✅ |
| 22 | Automated gate | `pnpm lint && pnpm typecheck && pnpm test && pnpm build` | lint 0 · typecheck 0 · test 0 (**485 passed, 23 skipped**, 34 files) · build 0 | ✅ |
| 23 | Targeted E2E regression | Playwright: 2 new `lancamentos.spec.ts` cases + `design.spec.ts` | 2/2 passed; `design.spec.ts` 11/11 passed | ✅ |
| 24 | Visual QA | `docs/evidence/visual-qa/report.json` (390/1440) | 0 off-token colours, 0 overflow, 0 console errors, 0 pending findings | ✅ |

Full probe output: `docs/evidence/run-task-7.3/prod-probe.json`; deploy/probe
summary: `docs/evidence/run-task-7.3/summary.md`; prod route captures:
`docs/evidence/run-task-7.3/prod-*.png`. Final probe run had `consoleErrors: []`
and zero HTTP responses `>= 400`.

## Bugs / gaps found and fixed

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 1 | `/lancamentos?page=999` (any page past the last) surfaced the error boundary + console `Minified React error #441`: PostgREST answers `416` (`PGRST103`) for a range offset past the last row and `fetchLancamentos` treated it as a failure | **P1 (functional)** | `fetchLancamentos` now counts the filtered set on `PGRST103` and re-runs the real last page; verified in prod at limit 25 and 100 — `517627d` |
| 2 | Manual `/lancamentos` form accepted a category whose direction did not match the transaction direction (MCP already rejected this; UI/server action did not, so data integrity depended on trusting the picker) | **P1 (integrity)** | server-side `validateCategoryDirection` in create/update actions returns a field error (`categoryId`); verified in prod: rejection + 0 rows written — `517627d` |
| 3 | `/lancamentos?editar=<transfer-leg-id>` rendered the edit form for a transfer leg even though edits are rejected and row links hide the action (dead-end UX) | P2 (UX) | page detects `editingRow.transferId` and shows an explanatory alert instead of the edit form — `517627d` |
| 4 | `tests/e2e/design.spec.ts` 11px exemption missed the `.kicker` class (portfolio eyebrow variant of `label-mono`), failing 3 Chromium tests on the current landing page | P1 (coverage) | added `kicker` to the documented system-chrome exemption; 11/11 design tests pass — `517627d` |
| 5 | `/previsao` had no automated E2E golden proof (7.915,49 + arroz toggle 7.815,49 + VA/POD cards) | P1 (coverage) | `tests/e2e/previsao.spec.ts` — `a954d09` |
| 6 | `/salario` had no automated E2E proof (2.422,93 + `payroll_runs` detail persisted) | P1 (coverage) | `tests/e2e/salario.spec.ts` — `d568b9c` (pitfall: two `role="status"` nodes; scope selectors) |
| 7 | `/contas` had no automated E2E proof (37 bills, outside-cash items isolated from KPIs) | P1 (coverage) | `tests/e2e/contas.spec.ts` — `e51bb8f` |
| 8 | Matrix pass: wordmark/typography alignment and contrast nits across routes | P2 (visual) | `a93b9d6` `f85f6c0` `1b4c361`; `docs/visual-qa.md` 14/14 clean |

No P0 was found in production. No known open P0/P1 at release.

## Pending / out of scope

- **P2 UX (accepted pending):** the manual transaction form still lists
  categories from both directions and relies on the server-side validation
  above to reject mismatches (field error shown). Client-side filtering of the
  category select by the chosen direction would remove the error path; not a
  data-integrity gap anymore.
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
