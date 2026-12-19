# Changelog

All notable changes to **MiMoney** are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/).

## [Unreleased]

### Changed

- **Magic link por ambiente (fix: sempre apontava para localhost).** A origem
  do callback agora vem de `src/lib/auth/site-url.ts`:
  `NEXT_PUBLIC_SITE_URL` → `VERCEL_ENV` (production =
  `https://mimoney.marcelinosandroni.com`; preview/development =
  `https://mimoney.dev.marcelinosandroni.com`) → `http://localhost:3000` apenas
  em dev local fora da Vercel. Supabase Auth Site URL passou de
  `http://localhost:3000` para o domínio de produção com Redirect URLs para
  prod/dev/localhost. Domínio `mimoney.dev.marcelinosandroni.com` adicionado ao
  projeto Vercel e apontado para deployment de preview (`NEXT_PUBLIC_SITE_URL`
  de preview = dev). Callback `{base}/auth/callback?next=/`.
- **Custom domain: `https://mimoney.marcelinosandroni.com`.** Subdomain added to
  Vercel project `mimoney` on the Vercel-managed DNS for `marcelinosandroni.com`
  (TLS by Vercel); `NEXT_PUBLIC_SITE_URL` in production and all canonical/MCP
  URLs in code, docs and tests now point to it. Legacy alias
  `mimoney-orcin.vercel.app` stays live; `mimoney.vercel.app` remains third-party.
- **Theme: Matrix → carbon.** The app now ships the **carbon** palette — the
  default of the design kit (`~/sdd-ai-stack/themes/carbon/tokens.css`) and of
  the portfolio — verbatim in `src/app/theme.css` (`#0a0d12` ground, `#11151c`
  raised, `#f4f1ea` text, `#94a3b8`/`#7d8ba0` muted ramp, `#baf336` lime,
  `#45dfa4` mint, `#93c5fd` slate blue, `#1e2633`/`#2d384b` borders; Manrope +
  JetBrains Mono + Playfair Display for the editorial voice). `<html
  data-theme="carbon">`, `viewport.themeColor = "#0a0d12"`. Zero matrix hex
  left in `src/` (guarded by `tests/unit/theme-tokens.test.ts`), icons and OG
  card regenerated, SDD docs updated, 14 visual-QA prints re-captured
  (0 off-ramp pixels, 0 contrast/tap-target/overflow findings).

## [1.0.0] — 2026-12-18

First production release. 44 tasks across phases 0–7, deployed at
<https://mimoney-orcin.vercel.app> (custom domain pending owner decision).

### Added

**Phase 0 — Bootstrap**
- Project scaffold from `create-sdd-ai-stack` (Next.js 16 App Router, TypeScript
  strict, Tailwind v4, shadcn/ui, Biome, Vitest, Playwright), Node 22 via
  `.nvmrc` + `engines`, pnpm 12.15.0.
- SDD docs (`APP-STACK.md`, `APP.md`, `ARCHITECTURE.md`, `stacks/supabase.md`,
  `specs/PLAN.md`, `specs/ROADMAP.md`) and Zod-validated env contract
  (`src/lib/server/env.ts`, `.env.example`, `pnpm env:check`).
- Matrix theme base (`[data-theme="matrix"]` tokens, Manrope + JetBrains Mono,
  dark-only) and layout shell.
- Infrastructure: GitHub repo `marcelinosandroni/mimoney`, Supabase project
  `mimoney` (`sxepnbsjhcpapbjkfgao`, `sa-east-1`), Vercel project `mimoney`.
- GitHub Actions CI (`lint → typecheck → test → build`) and `GET /api/health`
  (service-role `health_check` probe → `200 {"db":"ok"}`).

**Phase 1 — Domain + database**
- Versioned migrations: `accounts`, `categories`, `transactions`, `bills`,
  `import_batches`, `payroll_settings`, `payroll_runs`, `transfers`
  (atomic two-leg constraints), RLS on every table, `mcp_tokens`,
  `audit_log`, `mcp_idempotency`; money as `bigint` cents.
- Pure domain (`src/lib/domain/*`): realized totals with the §3.13 counting rule
  (126 − 9 refunds − 6 voided − 1 CDB = 110), refund pairing, balance
  (cash + banks + liquidity; cards and POD outside), neutral transfers,
  forecast to 31/12 with scenarios, payroll 2026 (INSS/IRRF), bills parser,
  shared Zod schemas.
- Fixtures copied to `tests/fixtures/financeiro/` with `SHA256SUMS` and a guard
  test that forbids reading `~/financeiro`.

**Phase 2 — Realized + dashboard**
- Caixa/Alelo CSV parsers with `external_hash` sha256 dedupe.
- Idempotent `pnpm import:fixtures` seed (accounts, categories, both statements,
  refund links, CDB apply/redeem transfer pair, bills, "galinhas" reconciliation)
  that asserts the golden numbers on read-back.
- Single-user login (`/login`, magic link + e-mail allowlist, `/auth/callback`,
  route protection).
- Dashboard `/` with KPIs, daily series and category bars: R$ 10.247,00 in,
  R$ 8.129,49 out, R$ 2.117,51 net, R$ 1.892,56 available (18/12).
- `/lancamentos`: paginated list, filters (period, account, category, direction),
  CRUD via Server Actions, refund badges (paired / unpaired / voided purchase)
  and transfer badges; KPIs ignore refunds and transfers.

**Phase 3 — MCP read-only (MVP)**
- `mcp_tokens` with scopes (`read`, `write`, `admin`), sha256-only storage and
  `pnpm mcp:token create|list|revoke`.
- `/api/mcp` Streamable HTTP (stateless, Bearer auth, scope check) and stdio
  entrypoint `pnpm mcp` sharing one dispatcher (`src/lib/mcp/*`).
- 5 read tools over the domain: `get_balance`, `list_transactions`,
  `get_realized`, `get_forecast`, `list_bills`; `pnpm mcp:smoke`
  (initialize → tools/list → `get_balance(2026-12-18)` = 189256).
- `audit_log` on every tool call with sanitized params (secrets `[REDACTED]`,
  CSV payloads `[OMITTED]`) and `result_summary`.

**Phase 4 — MCP write**
- Write infrastructure: scope enforcement, mandatory `idempotency_key`
  (8..128 chars), `dry_run` previews, `mcp_idempotency` store, HTTP preflight
  answering 400 `-32602` (bad envelope) and 409 `-32009` (conflicting key).
- 9 write tools: `create_transaction`, `update_transaction`,
  `delete_transaction`, `upsert_bill`, `mark_bill_paid`, `link_refund`,
  `create_transfer` (atomic 2-leg RPC), `import_extrato` (dedupe + dry-run
  preview), `compute_payroll`. 14 tools total.
- Integration coverage for write tools against local Postgres.

**Phase 5 — Forecast + payroll UI**
- `/previsao`: daily table 19/12→31/12, waterfall, scenario toggles
  (arroz −60/−100, advogado), VA/POD on their own line — R$ 7.915,49 golden.
- `/salario`: payroll form (INSS/IRRF, dependents, health, dental) with
  `payroll_runs` history — net R$ 2.422,93.

**Phase 6 — Bills, import, config UI**
- `/contas`: bills by status/priority, "outside cash" panel, pay/receive creates
  one transaction and the next monthly occurrence.
- `/importar`: CSV upload → preview → dedupe → batch report; paid-bill
  reconciliation (§3.14).
- `/config`: accounts, categories, MCP token management (create/revoke scopes)
  and MCP docs for all 14 tools.

**Phase 7 — Design, deploy, QA, handoff**
- Unified Matrix header across all routes, 390px overflow fixes, contrast fixes;
  `docs/visual-qa.md` + `docs/evidence/visual-qa/report.json` (0 off-token
  colours, 0 pending findings); native date/month picker glyphs on the green
  token (`254f4b9`).
- Production deploy on Vercel (`https://mimoney-orcin.vercel.app`), 11/11
  migrations on the remote Supabase, authenticated smoke of the dashboard (7/7
  routes `200`), health probe and MCP (`get_balance` → R$ 1.892,56) —
  `docs/evidence/run-task-7.2/summary.md`.
- Dogfood exploratory QA on production (`docs/dogfood.md`, 24 checks, 0 console
  errors) with 4 bugs found and fixed (`517627d`): out-of-range page hit the
  error boundary (now counts + clamps to the last page), manual form accepted a
  category of the opposite direction (server-side validation), transfer-leg edit
  rendered a useless form (alert only now), e2e `.kicker` 11px exemption;
  redeployed as `dpl_9KvZAHTSYam6E52A7SF8jHHUZqeY`. Zero open P0/P1 (one P2 UX:
  category select still lists both directions).
- README (reproducible setup + full MCP reference), this CHANGELOG, closed
  `SDD/specs/PLAN.md`, phase archive in `SDD/specs/history/phases/`, git tag
  `v1.0.0`.

### Notes
- `mimoney.vercel.app` is owned by a third party; production uses the Vercel
  alias `mimoney-orcin.vercel.app`. Custom domain is an open decision of the
  owner (`mimoney.com`, `mimoney.io`, `mimoney.finance`, `usemimoney.com.br`
  are candidates; `.com.br` and `.app` are taken).
- MCP semantics: scope `read` → 5 tools; scope `write` → 14 tools; missing/invalid token
  → 401; insufficient scope → 403; replayed `idempotency_key` → same result;
  conflicting payload → 409.
- Not in scope for 1.0: multi-user, Open Finance/bank sync, native mobile,
  investments, NF-e/boleto, admin MCP tools (admin scope is CLI/UI only).

[1.0.0]: https://github.com/marcelinosandroni/mimoney/releases/tag/v1.0.0
