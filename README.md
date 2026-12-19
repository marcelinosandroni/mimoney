# MiMoney

> Personal finance control for a single owner. Replaces the spreadsheets in
> `~/financeiro` with a web app (**Next.js 16** + **Supabase** + **Vercel**) and
> exposes **every** capability as an **MCP server** (`/api/mcp` + stdio) over the
> same domain layer (`src/lib/domain/*`).
>
> **Production:** <https://mimoney.marcelinosandroni.com> · **Version:** `v1.0.0`

Single-user (magic-link login + e-mail allowlist), pt-BR UI, **carbon** theme
(dark-only — the default palette of the SDD kit and of the portfolio). Money is always **integer cents** (`bigint` in Postgres), dates use
`America/Sao_Paulo`.

## Golden numbers (the ledger's contract)

The fixtures in `tests/fixtures/financeiro/` (sha256-pinned, `SHA256SUMS`) must
always reproduce:

| Metric | Value |
| --- | --- |
| Income 30/11–18/12 (no refunds) | R$ 10.247,00 |
| Expenses 30/11–18/12 | R$ 8.129,49 |
| Net for the period | R$ 2.117,51 |
| Counted entries | 110 (126 gross − 9 refunds − 6 voided purchases − 1 CDB application) |
| Available on 18/12 | R$ 1.892,56 (cash 1.891,17 + C6 1,39) |
| Forecast 31/12 | R$ 7.915,49 = cash 3.915,49 + cards 4.000 (VA 2.000 + POD 2.000) |
| Net payroll 31/12 | R$ 2.422,93 |

## Stack

- **Next.js 16** (App Router, React 19, Server Components + Server Actions, Route Handlers)
- **Supabase** (Postgres, Auth magic link, RLS on every table, `sa-east-1`)
- **Tailwind CSS v4** + shadcn/ui, **carbon** theme tokens (`SDD/DESIGN.md`)
- **TypeScript** strict, **Zod** schemas, **Biome** (lint + format)
- **Vitest** (unit + integration) and **Playwright** (E2E against the production build)
- **MCP** via `@modelcontextprotocol/sdk` — Streamable HTTP (`/api/mcp`) and stdio (`pnpm mcp`)
- **Node 22 LTS** (`.nvmrc`, `engines`), **pnpm 12.15.0**, **Vercel** deploy
- Spec-driven: rules live in [`SDD/`](./SDD) — read [`SDD/AGENTS.md`](./SDD/AGENTS.md) first.

## Requirements

| Tool | Version / notes |
| --- | --- |
| Node.js | 22.x (`nvm use` reads `.nvmrc`) |
| pnpm | 12.15.0 (`corepack enable` or `npm i -g pnpm@12.15.0`) |
| Supabase CLI | logged in (`supabase login`); project `mimoney` = `sxepnbsjhcpapbjkfgao` |
| Vercel CLI | optional, only to deploy / inspect env |
| Playwright browsers | `pnpm exec playwright install chromium firefox` (E2E only) |

## Setup (reproducible, from zero)

```bash
# 1. Clone + runtime
git clone https://github.com/marcelinosandroni/mimoney.git
cd mimoney
nvm use                 # Node 22 from .nvmrc
corepack enable
pnpm install --frozen-lockfile

# 2. Link the Supabase project (or use a local stack: supabase start)
supabase login
supabase link --project-ref sxepnbsjhcpapbjkfgao

# 3. Environment — copy the contract and fill real values
cp .env.example .env.local
$EDITOR .env.local
pnpm env:check          # zod-validates every required var (fails with a clear message)

# 4. Apply migrations (11 versioned files in supabase/migrations)
supabase db push        # remote (linked project). Local: supabase db reset

# 5. Seed the ledger from the fixtures (idempotent; asserts the golden numbers)
pnpm import:fixtures

# 6. Run
pnpm dev                # http://localhost:3000  →  redirects to /login
```

### Environment variables (`.env.example`)

| Variable | Scope | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | anon key — RLS enforced, reads 0 rows without a session |
| `SUPABASE_SERVICE_ROLE_KEY` | **server only** | MCP dispatcher, imports, seeds, health probe. Never import in client code |
| `ALLOWED_EMAIL` | server | single-user allowlist: the only e-mail that can log in |
| `NEXT_PUBLIC_SITE_URL` | public | canonical origin for auth callbacks and metadata. When unset, `src/lib/auth/site-url.ts` derives it: Vercel `production` → `https://mimoney.marcelinosandroni.com`, Vercel `preview`/`development` → `https://mimoney.dev.marcelinosandroni.com`, local dev only → `http://localhost:3000` |
| `VERCEL_ENV` | Vercel | injected by Vercel (`production` \| `preview` \| `development`), used by the site-url helper |
| `NODE_ENV` | — | `development` / `production` |

MCP clients also read a **token** (`MIMONEY_MCP_TOKEN`, see below) — that is a
client secret, not an app env var.

### Migrations (`supabase/migrations/`)

`health_check` → `core_schema` → `import_batches` → `payroll` → `transfers` →
`rls` → `mcp_tokens` → `audit_log` → `audit_log_result_summary` →
`mcp_idempotency` → `audit_log_write_fields`.

Every public table has **RLS enabled**: owner policy `auth.uid() = owner_id`;
`mcp_tokens`, `audit_log` and `mcp_idempotency` are written only by
`service_role` (via RPCs); the `anon` key reads **0 rows** everywhere.

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | Next dev server on :3000 |
| `pnpm build` / `pnpm start` | Production build / serve |
| `pnpm lint` / `pnpm lint:fix` / `pnpm format` | Biome check / autofix / format |
| `pnpm typecheck` | `tsc --noEmit` (strict) |
| `pnpm test` | Vitest run (unit + integration; integration tests needing local Postgres skip unless `LOCAL_*` env is set) |
| `pnpm test:unit` | Vitest watch |
| `pnpm test:coverage` | Vitest with coverage |
| `pnpm test:e2e` | Playwright (builds + starts the app itself; `E2E_TARGET=dev` for a fast loop) |
| `pnpm env:check` | Validates `.env.local` against the zod env schema |
| `pnpm import:fixtures` | Idempotent seed/import of the fixtures into Supabase (asserts golden numbers) |
| `pnpm mcp:token <create\|list\|revoke>` | MCP token lifecycle (see below) |
| `pnpm mcp` | MCP **stdio** server (same dispatcher as `/api/mcp`) |
| `pnpm mcp:smoke` | End-to-end stdio check: initialize → tools/list → `get_balance(2026-12-18)` = 189256 |
| `pnpm theme:qa` / `pnpm theme:audit` | Theme QA (Playwright DOM audit / pixel audit) |

## Importing the extrato

Three equivalent doors — all share `src/lib/domain/csv-import.ts` + `src/lib/import/*`:

1. **UI `/importar`** — upload the Caixa or Alelo CSV → preview → confirm → batch
   report (file sha256, lines, imported, duplicates, errors, reconciled bills).
2. **CLI `pnpm import:fixtures`** — reads `tests/fixtures/financeiro/`, seeds the
   owner, accounts, categories, both statements, refund links, the CDB
   apply/redeem transfer pair, `bills` from `contas.csv`, reconciles the paid
   "galinhas" bill (§3.14) and then reads the DB back to assert the golden
   numbers. A second run inserts **0** rows (everything is a duplicate).
3. **MCP `import_extrato`** — `kind: "caixa" | "alelo"` + `csv_base64` (or plain
   `csv`), `dry_run: true` for a preview without writing.

Rules that hold on every path:

- **Dedupe by `external_hash`** = sha256 of
  `data|estabelecimento|tipo|valor|categoria|detalhe` (Alelo also includes
  `cartao`). Re-importing never duplicates; each run records an `import_batches`
  row.
- Refunds are flagged `is_refund` and paired to the purchase (`refund_of_id`);
  only the net counts (plan §3.1 / §3.13).
- CDB apply/redeem are stored as **neutral two-leg transfers**, never income or
  expense.
- Bills already settled in the statement (e.g. the R$ 110,00 "3 galinhas + 1
  galo") are reconciled as `pago` with `paid_transaction_id` — no second expense.
- CI never reads `~/financeiro`; a guard test fails if `src/` or `tests/` ever
  mentions that path. When the real CSV changes, update the fixture + `SHA256SUMS`
  in an explicit commit.

## MCP

**One dispatcher, two transports, 14 tools** over `src/lib/domain/*`.

| Transport | How | Auth |
| --- | --- | --- |
| Streamable HTTP (production) | `POST https://mimoney.marcelinosandroni.com/api/mcp` | `Authorization: Bearer *** |
| stdio (local) | `pnpm mcp` — reads token from `FINANCEIRO_MCP_TOKEN` (fallback `MIMONEY_MCP_TOKEN`) | same token table |

The HTTP endpoint is **stateless** (`POST` only; `GET`/`DELETE` → 405, no
`Mcp-Session-Id`), accepts `Accept: application/json, text/event-stream`
(it answers JSON or SSE — SSE by default for curl) and caps bodies at 4 MB.

### Auth, scopes, tokens

- Header `Authorization: Bearer <token>` is **mandatory**: missing, malformed,
  unknown or revoked → **401** `{"error":"unauthorized"}` before anything runs.
- Tokens look like `mm_…` (32 random bytes, base64url). The database stores only
  the **sha256 hash** (`mcp_tokens.token_hash`) plus name, scope and timestamps;
  the clear token is printed **once**.
- Scopes: `read` (5 read tools), `write` (read + all write tools), `admin`
  (reserved for CLI/UI rotation + audit; same tool access as `write`). A `read`
  token calling a write tool → **403** (`-32003`). `tools/list` only lists the
  tools the token's scope allows.
- `last_used_at` is updated on every call.

```bash
# Create (prints the token ONCE — copy it to your client / .env)
pnpm mcp:token create --name hermes-dev --scope write
# List (metadata only — never the hash)
pnpm mcp:token list
# Revoke by id, id prefix or exact token name (idempotent)
pnpm mcp:token revoke hermes-dev
```

Local stdio: MCP clients spawn `pnpm mcp` with `MIMONEY_MCP_TOKEN=mm_…`
in the environment. Smoke test: `MIMONEY_MCP_TOKEN=mm_… pnpm mcp:smoke`.

### Tools (14 = 5 read + 9 write)

**Read — scope `read`**

| Tool | Parameters | Use |
| --- | --- | --- |
| `get_balance` | `date?` (ISO `YYYY-MM-DD`, default today in `America/Sao_Paulo`) | Available = cash + banks + daily liquidity (`availableCents`/`availableBrl`). Cards go in `cards[]` (never in available); excluded/outside accounts in `outside[]`. `get_balance("2026-12-18")` → `189256` (R$ 1.892,56). |
| `list_transactions` | `from`, `to` (required, inclusive), `account?` (id or name), `category?` (id or name), `direction?` (`in`\|`out`), `q?` (text search in description/detail), `limit?` (1..500, default 100) | Ledger rows, newest first; includes refund flags (`isRefund`, `refundOfId`) and transfer legs (`transferId`). Returns `count`, `totalCount`, `hasMore`. |
| `get_realized` | `from`, `to` (required, inclusive) | Period totals: `entriesCents`, `exitsCents`, `netCents`, `consideredCount`, `grossCount`, `excluded`, `refunds` summary, `byCategory` and `byDay`. Excludes refunds, paired/voided purchases and transfers (plan §3.13). |
| `get_forecast` | `to?` (ISO date, default 31/12 of `as_of`), `as_of?` (default today) | Day-by-day projected balance (`dinheiroFinalCents`, cards bucket `cartoes`, `totalCents`), open bills in the window, payroll estimate, and scenarios (`arroz-60`, `arroz-100`, `advogado` when the bills exist). |
| `list_bills` | `status?` (`aberto`\|`pago`\|`recebido`\|`condicional`\|`retido`\|`zerado`\|`a_renegociar`), `due_before?` (ISO date, inclusive; bills without a due date are excluded) | Bills/debts ordered by due date, priority, id. Amounts in cents (`amountMinCents`/`amountMaxCents`). |

**Write — scope `write`. Every write tool requires `idempotency_key` (string, 8..128 chars after trim) and accepts `dry_run` (boolean).**

| Tool | Parameters | Use |
| --- | --- | --- |
| `create_transaction` | `occurred_on`, `account_id`, `direction`, `amount_cents` (>0 int), `description`, `category_id?`, `detail?`, `source?` (`manual` default), `external_hash?`, `is_refund?`, `refund_of_id?` | Insert a ledger entry. Category must exist and match the direction; a refund is always `in` and points to an `out` purchase. Returns `{ transaction }`. |
| `update_transaction` | `id` + any of `occurred_on`, `account_id`, `direction`, `amount_cents`, `category_id`, `description`, `detail`, `is_refund`, `refund_of_id` | Partial update; the resulting row is re-validated by the domain. A transfer leg cannot be edited alone. |
| `delete_transaction` | `id` | Hard delete. A transfer leg deletes the **whole pair**. Refuses rows referenced by `bills.paid_transaction_id` or by refunds. Returns `{ deleted: true, id }`. |
| `link_refund` | `refund_id` (uuid, `is_refund=true` + `in`), `purchase_id` (uuid, `out`, not a refund/transfer) | Pairs the refund to the purchase; refund ≤ purchase allowed (partial); cycle-checked. From then on `get_realized` nets it. |
| `create_transfer` | `from_account_id`, `to_account_id` (distinct, active), `amount_cents` (>0 int), `occurred_on`, `description?`, `kind?` (`cdb_apply`\|`cdb_redeem`\|`internal`, inferred from the accounts) | Atomic 2-leg pair (`out` + `in`, same amount/date/`transfer_id`) via the `create_transfer` RPC — never a single leg. Neutral in `get_realized`; `get_balance` only redistributes. Returns `{ transfer, legs: [out, in] }`. |
| `upsert_bill` | `id?` (omit to create), `kind` (`pagar`\|`receber`), `description`, `amount_min_cents`, `amount_max_cents`, `precision` (`exact`\|`estimate`\|`range`), `due_on?`, `status`, `recurrence` (`monthly`\|`none`), `source?`, `note?`, `priority` (1..3) | Creates or updates a bill; `exact` requires min == max. Preserves `paid_transaction_id` on update. |
| `mark_bill_paid` | `bill_id`, `paid_on`, `account_id?` (default: the single active cash account), `amount_cents?` (required for estimate/range), `category_id?` | Marks an open bill paid/received, creates **one** transaction with deterministic `external_hash` `bill:<id>:<YYYY-MM>` and links `paid_transaction_id`. Refuses already-paid bills. `recurrence: monthly` spawns the next month's bill. |
| `import_extrato` | `kind` (`caixa`\|`alelo`), `csv_base64` **or** `csv` (plain text), `filename?` | Parse → dedupe by `external_hash` → insert only new rows → `import_batches` → §3.14 reconciliation. Returns a compact report (`lines`, `imported`, `duplicates`, `errors`, `reconciled`) — never the CSV. `dry_run` = preview, 0 writes. |
| `compute_payroll` | `gross_cents`, `vale_cents?`, `dependents?` (0..20), `health_cents?`, `dental_cents?`, `other_deductions_cents?`, `irrf_mode?` (`dependent` default \| `simplified` \| `auto`) | Pure INSS/IRRF 2026 calculation — persists nothing. Holerite 31/12 → `netCents: 242293`. `dry_run` is irrelevant. |

Write envelope rules:

- `idempotency_key` **mandatory** (8..128 chars). Same key + same payload → the
  stored result is replayed, nothing is duplicated. Same key + **different**
  payload (or a key still in flight) → **409**.
- `dry_run: true` validates and returns a preview (`dryRun: true`) **without
  persisting** and without touching the idempotency store. A dry-run still gets
  an `audit_log` row.
- Unknown/extra parameters are rejected (strict zod schemas).

### JSON-RPC examples

Every call is a JSON-RPC 2.0 `POST` with two headers:

```bash
export MIMONEY_MCP_TOKEN="mm_…"          # from pnpm mcp:token create
export MIMONEY_MCP_URL="https://mimoney.marcelinosandroni.com/api/mcp"
```

**initialize**

```bash
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'
# → event: message
# data: {"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"mimoney","version":"1.0.0"}},"jsonrpc":"2.0","id":1}
```

**tools/list**

```bash
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
# → result.tools: the 14 tools allowed for the token scope (5 for a read token)
```

**tools/call `get_balance`** (read)

```bash
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_balance","arguments":{"date":"2026-12-18"}}}'
# → result.content[0].text = {"asOf":"2026-12-18","availableCents":189256,"availableBrl":"R$ 1.892,56",
#     "components":[…],"cards":[…],"outside":[…]}   (also in structuredContent)
```

**tools/call `create_transaction` — `dry_run` first** (write, validates + previews; `<account-uuid>` = an `accountId` from `list_transactions` or `/config`)

```bash
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"create_transaction","arguments":{
        "idempotency_key":"readme-demo-0001",
        "dry_run":true,
        "occurred_on":"2026-12-18",
        "account_id":"<account-uuid>",
        "direction":"out",
        "amount_cents":1234,
        "description":"Compra de exemplo"
      }}}'
# → {"dryRun":true,"action":"create","transaction":{…preview, id "(dry-run)"…}}  — 0 rows written
```

**tools/call `create_transaction` — commit, then replay the same key**

```bash
# 1) same payload with dry_run:false (or omitted) → creates ONE row
-d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"create_transaction","arguments":{
      "idempotency_key":"readme-demo-0001",
      "occurred_on":"2026-12-18",
      "account_id":"<account-uuid>",
      "direction":"out",
      "amount_cents":1234,
      "description":"Compra de exemplo"}}}'
# → {"dryRun":false,"action":"create","transaction":{"id":"<uuid>",…}}

# 2) retry the exact same request → same stored result (no duplicate)
# 3) reuse the key with a different payload (e.g. amount_cents: 9999) → HTTP 409
#    {"jsonrpc":"2.0","id":6,"error":{"code":-32009,"message":"409 Conflict: idempotency_key 'readme-demo-0001' já foi usada em create_transaction com payload diferente"}}
```

Reverse a write with `delete_transaction` (same envelope: `idempotency_key` +
new `id`). `get_balance` returns to the previous value.

**tools/call `compute_payroll`** (pure, nothing persisted)

```bash
-d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"compute_payroll","arguments":{
      "idempotency_key":"readme-payroll-0001",
      "gross_cents":950000,"vale_cents":380000,"dependents":2,
      "health_cents":94000,"dental_cents":2121}}}'
# → {"netCents":242293,…,"inssCents":98809,"irrfCents":132777,…}
```

### `audit_log` and idempotency

- **Every** tool call (read, write and `dry_run`) writes **exactly one**
  `audit_log` row from the dispatcher wrapper: `tool`, `called_at`, `token_id`,
  `token_name`, `scope`, `params` (sanitized: keys containing
  token/secret/key/password/authorization → `[REDACTED]`, `csv*` → `[OMITTED]`,
  long strings truncated), `result_summary` (jsonb, truncated for big payloads),
  `ok`, `error`, `duration_ms`, `dry_run`, `idempotency_key`.
  Auditing never breaks a call (failures are only logged server-side).
- **Idempotency** lives in `mcp_idempotency`: unique `(owner_id, tool,
  idempotency_key)`, columns `status` (`pending`/`done`), `request_hash`,
  `result` (jsonb). The wrapper claims the key *before* executing, stores the
  result on success, and **releases** the claim on a failed result so a corrected
  retry can use the key again. Replay = same canonical payload hash
  (envelope removed) returns the stored `CallToolResult`.

### Errors

| HTTP | JSON-RPC code | When |
| --- | --- | --- |
| **401** | — (`{"error":"unauthorized"}`) | Missing/malformed/unknown/revoked Bearer token. Nothing executes. |
| **403** | `-32003` | Token scope cannot call the tool (`read` token → write tool). Body: `{"jsonrpc":"2.0","id":…,"error":{"code":-32003,"message":"Forbidden: token scope 'read' cannot call write tool 'create_transaction'"}}`. |
| **400** | `-32602` | Write call with a missing/invalid envelope (`idempotency_key` not a string of 8..128 chars, `dry_run` not boolean) or invalid JSON (`-32700`). Also invalid tool params at the tool level. |
| **409** | `-32009` | `idempotency_key` already used for this tool with a **different** payload, or still in flight (`pending`). |
| **405** | `-32000` | `GET` / `DELETE` on `/api/mcp` (stateless: `POST` only). |
| **413** | `-32000` | Request body > 4 MB. |
| **503** | — (`{"error":"service unavailable"}`) | Token store/database unreachable. |
| 200 + `isError: true` | — | Tool-level validation/business failure (e.g. account not found, bill already paid, refund > purchase). Text explains in pt-BR; no stack trace/JWT/connection string ever leaks. |

### Hermes (dev) registration

```yaml
mcp_servers:
  mimoney:
    url: "https://mimoney.marcelinosandroni.com/api/mcp"
    headers:
      Authorization: "Bearer ${env:MIMONEY_MCP_TOKEN}"
    timeout: 60
```

With that in `~/.hermes/profiles/<profile>/config.yaml` (and `MIMONEY_MCP_TOKEN`
in the profile `.env`), an agent calls `get_balance` and gets
`availableCents: 189256` (R$ 1.892,56) for 2026-12-18.

## Testing & CI

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build   # the gate (CI runs exactly this)
pnpm exec playwright install chromium firefox            # once
pnpm test:e2e                                            # builds + starts the production build
```

- **Vitest** — `tests/unit` (domain with fixtures, MCP tools, write infra, UI
  helpers) and `tests/integration` (golden numbers, Postgres-backed MCP tests
  that run only when `LOCAL_*` env vars from `supabase status -o env` are exported).
- **Playwright** — `tests/e2e`: login, dashboard golden numbers, CRUD, paired
  refund, neutral transfer, forecast, salary, bills, import, config; screenshot
  artifacts in `docs/screenshots/`.
- **GitHub Actions** (`.github/workflows/ci.yml`) — on PR and push to `main`:
  `pnpm install --frozen-lockfile` → `lint` → `typecheck` → `test` → `build`
  (Node from `.nvmrc`, pnpm 12.15.0, env from repository secrets).
- **Visual QA** — `docs/visual-qa.md` + `docs/evidence/visual-qa/report.json`:
  390×844 and 1440×900 across all screens, 0 colours outside the carbon tokens,
  0 pending findings.

## Deploy

- **Vercel** project `mimoney` (team `marcelinosandronis-projects`), framework
  Next.js, Node 22.x, git-connected to `main`.
- **Production URL:** <https://mimoney.marcelinosandroni.com>
  (`/api/health` → `200 {"db":"ok"}`; `/api/mcp` → MCP endpoint).
- **Last production deploy:** `dpl_9KvZAHTSYam6E52A7SF8jHHUZqeY` from commit
  `517627d` (2026-12-18); evidence in `docs/evidence/run-task-7.2/` and
  `docs/evidence/run-task-7.3/`.
- Env vars in Vercel (production/preview/development):
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
  `SUPABASE_SERVICE_ROLE_KEY`, `ALLOWED_EMAIL`, `NEXT_PUBLIC_SITE_URL`.
- **Custom domain:** <https://mimoney.marcelinosandroni.com> — added to project
  `mimoney` on Vercel (DNS on Vercel nameservers; TLS by Vercel). **Dev/preview
  domain:** <https://mimoney.dev.marcelinosandroni.com> — preview deployments
  are aliased there so the magic-link callback uses the dev host outside
  production. The legacy production alias `mimoney-orcin.vercel.app` is kept
  live. `mimoney.vercel.app` belongs to a third party (it redirects to another
  app) and is never used.
- **Magic-link origin:** `resolveSiteUrl` (`src/lib/auth/site-url.ts`) is the
  single switch: `NEXT_PUBLIC_SITE_URL` → Vercel `VERCEL_ENV` (production vs
  dev) → local-dev-only fallback. `emailRedirectTo` is always
  `{base}/auth/callback?next=/`. Supabase Auth Site URL is the production
  domain; Redirect URLs allow prod, dev and `http://localhost:3000/**`.

## Project layout

```text
src/
  app/                 App Router routes: /login, / (dashboard), /lancamentos, /previsao,
                       /salario, /contas, /importar, /config, /api/health, /api/mcp, /auth/callback
  lib/domain/          THE single business-rule layer (pure, zod): balance, realized,
                       refunds, transfers, forecast, payroll, bills, csv-import
  lib/mcp/             dispatcher: registry, auth, scopes, write envelope (idempotency +
                       dry_run), audit, stdio entrypoint, tools/{read,write-*}
  lib/server/          Supabase clients (service_role only here), env schema, health probe
  lib/import/          shared CSV import service + reconciliation
  components/          carbon UI shell
supabase/migrations/   11 versioned SQL migrations (tables, RLS, RPCs)
scripts/               import-fixtures, mcp-token, mcp-smoke, theme-qa, visual-qa, check-rls
tests/                 unit, integration, e2e, fixtures (sha256-pinned CSVs)
docs/                  visual-qa.md, evidence/, screenshots/
SDD/                   spec-driven rules, APP.md, ARCHITECTURE.md, specs/PLAN.md, specs/history/
```

## Documentation

| Document | What it covers |
| --- | --- |
| [`SDD/AGENTS.md`](./SDD/AGENTS.md) | Agent laws + delivery flow (read first) |
| [`SDD/APP.md`](./SDD/APP.md) | Product, stack, domain rules at a glance |
| [`SDD/ARCHITECTURE.md`](./SDD/ARCHITECTURE.md) | MCP-first / single domain, transfers, layers |
| [`SDD/specs/PLAN.md`](./SDD/specs/PLAN.md) | Roadmap status — all 44 tasks done, `v1.0.0` |
| [`SDD/specs/history/phases/`](./SDD/specs/history/phases) | Archived phase records (0–7) |
| [`CHANGELOG.md`](./CHANGELOG.md) | Feature history by phase |
| [`docs/dogfood.md`](./docs/dogfood.md) | Exploratory QA report on production (TASK-7.3) |
| [`docs/visual-qa.md`](./docs/visual-qa.md) | Visual QA report |
| [`SDD/DESIGN.md`](./SDD/DESIGN.md) | Carbon design tokens and components |

## License

Private — personal project of Marcelino Sandroni. All rights reserved.