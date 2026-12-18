# 🚀 MiMoney

> **Focus:** personal finance control for one owner, replacing spreadsheets in
> `/home/ec2-user/financeiro`. Single-user, pt-BR UI, **carbon** theme (the kit/portfolio default, dark-only).
> Every capability is exposed both as a web app and as an **MCP server** over the
> same domain layer.

## 🏗️ Stack and Architecture

Spec-Driven Development with **Next.js 16** (App Router), **Supabase** (Postgres +
Auth + RLS), Tailwind v4 + shadcn/ui, pnpm, Node 22 LTS, deploy on Vercel.

**Read this before touching a line of code:**

| Document | Scope |
| --- | --- |
| [🤖 AGENTS.md](./AGENTS.md) | **Agent laws + delivery flow (READ THIS FIRST)** |
| [🎯 specs/PLAN.md](./specs/PLAN.md) | The task being worked on RIGHT NOW |
| [🧠 APP-STACK.md](./APP-STACK.md) | Which stack this app uses (pointer) |
| [⚛️ stacks/next.md](./stacks/next.md) | Next.js 16 rules — **the default stack** |
| [🐘 stacks/supabase.md](./stacks/supabase.md) | Supabase, migrations, RLS, auth |
| [🗄️ stacks/database.md](./stacks/database.md) | Database access rules |
| [🗣 stacks/language.md](./stacks/language.md) | Output language — **English by default** |
| [🎨 DESIGN.md](./DESIGN.md) | Design system (carbon tokens, typography, components) |
| [🏗️ ARCHITECTURE.md](./ARCHITECTURE.md) | Global architecture (slices, domain, MCP) |
| [🧱 stacks/](./stacks/README.md) | TypeScript, Tailwind, shadcn, tests, Git, CI |

## 🛠️ Main Stack

- **App (fullstack):** Next.js 16 (App Router, Server Actions, Route Handlers) — **v1.0.0** (all phases 0–7 closed)
- **UI:** React 19.2 + Tailwind v4 + shadcn/ui, carbon theme (kit default; matrix/phosphor exist only as alternatives in the kit)
- **Data + Auth:** Supabase (Postgres, Auth magic link, RLS in every table)
- **Validation:** Zod (shared input/output schemas)
- **Tests:** Vitest (unit/integration) + Playwright (E2E)
- **Extra backend:** plain Node.js for the MCP stdio entrypoint (`pnpm mcp`); 14 MCP tools (5 read + 9 write)
- **Deploy:** Vercel (`mimoney-orcin.vercel.app` — project `mimoney`, deployed from `main`), Supabase `sxepnbsjhcpapbjkfgao` `sa-east-1` (mimoney.vercel.app é de terceiro; domínio próprio pendente de decisão do dono — candidates: mimoney.com, mimoney.io, mimoney.finance, usemimoney.com.br)

---

## 📝 App-Specific Details

- **Integrations:** Supabase (DB/Auth), MCP server at `/api/mcp` (Streamable HTTP,
  Bearer token) + `pnpm mcp` (stdio), `@modelcontextprotocol/sdk`.
- **Main features:**
  - Accounts/wallets, transactions with paired refunds, internal transfers
  - Realized period totals, daily dashboard, forecast to 31/12, bills/debts
  - CSV import (Caixa + Alelo) with sha256 dedupe, payroll net calculation
  - MCP over the same domain layer: 5 read tools (`get_balance`, `list_transactions`,
    `get_realized`, `get_forecast`, `list_bills`) + 9 write tools (`create_transaction`,
    `update_transaction`, `delete_transaction`, `upsert_bill`, `mark_bill_paid`,
    `link_refund`, `create_transfer`, `import_extrato`, `compute_payroll`); idempotency
    keys (`mcp_idempotency`), `dry_run`, `audit_log` per call
- **Critical business rules:**
  - **Refund is not income.** A refund pairs with its purchase; only the net counts.
  - **CDB daily liquidity is available cash**, not spending. **Cards are not cash**
    (available = cash + C6 + liquidity). POD balance stays out of available.
  - **Internal transfers are neutral** (`transfers` + two legs,
    `transactions.transfer_id`): never in realized in/out, never change net worth.
  - Va 2.000 + POD 2.000 on 31/12 (VR unused); POD for pharmacy/health/online, VA
    for groceries in Acopiara.
  - Reference numbers (must not diverge): entered R$ 10.247,00, left R$ 8.129,49,
    left over R$ 2.117,51, 110 counted entries, available 18/12 R$ 1.892,56,
    forecast 31/12 R$ 7.915,49, net salary R$ 2.422,93.
  - **Single domain:** every rule lives in `src/lib/domain/*`; MCP, Server Actions
    and UI only validate and call it.
- **Domain entities:** `accounts`, `categories`, `transactions`, `transfers`,
  `bills`, `payroll_settings`, `payroll_runs`, `import_batches`, `mcp_tokens`,
  `audit_log`, `mcp_idempotency` (money in `bigint` cents).
- **Authorisation rules:** single owner via Supabase Auth magic link + email
  allowlist; RLS owner policy on every table; `service_role` server-only. MCP:
  Bearer token with scopes (`read`/`write`/`admin`), 401 without token, 403 on
  insufficient scope, `idempotency_key` mandatory on writes, `audit_log` on every
  call.
- **Surfaces:** `/login`, `/` (dashboard), `/lancamentos`, `/previsao`, `/salario`,
  `/contas`, `/importar`, `/config`, `/api/health`, `/api/mcp`.
- **Reference docs:** `README.md` (setup + MCP reference), `CHANGELOG.md` (history
  by phase), `docs/visual-qa.md` (visual QA), `SDD/specs/history/phases/` (phase
  archive).