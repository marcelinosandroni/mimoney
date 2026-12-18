# 🏗️ GLOBAL ARCHITECTURE

> **Next.js 16, App Router, Vertical Slices + single domain layer, Supabase.**
> No separate `client/` vs `server/` — the framework *is* the boundary.

## 🧠 The principle

A **feature** (vertical slice) is the unit of UI change. It carries everything that
surface needs:

```text
src/features/ledger/
├── queries.ts       # READ entrypoint (auth + zod + domain/repo read)
├── actions.ts       # WRITE entrypoint (Server Action: auth → zod → domain)
└── ui/              # components with business meaning
```

**Business rules live in exactly one place:** `src/lib/domain/*` — pure functions
plus zod schemas (money in `bigint` cents), importing neither `next/*`, `@supabase/*`
nor any I/O. Everything else (Server Actions, MCP dispatcher, stdio CLI) validates,
persists and calls it. See **MCP-first / single domain** below.

## 📂 Root structure

```text
mimoney/
├── src/
│   ├── app/          # ROUTING only: pages, /api/health, /api/mcp
│   ├── features/     # 🌟 UI slices (queries.ts, actions.ts, ui/)
│   ├── lib/
│   │   ├── domain/   # ⚖️ ONLY layer with business rules (realized, refunds,
│   │   │             #    balance, transfers, forecast, payroll, bills)
│   │   ├── mcp/      # MCP dispatcher: tools → zod → domain → persist
│   │   │             #    owns audit_log, idempotency_key, dry_run
│   │   └── server/   # Supabase clients, repositories, env (server-only;
│   │                 #    service_role lives ONLY here)
│   ├── shared/       # ui/ (shadcn), lib/ (pure helpers), hooks/
│   └── proxy.ts      # network boundary + session refresh (NOT security)
├── SDD/              # the rules (what the agent reads)
├── supabase/
│   └── migrations/   # versioned SQL — the schema source of truth
├── tests/            # unit/ integration/ e2e/ + fixtures/financeiro/
└── public/
```

*(`lib/domain/*` in the product plan is `src/lib/domain/*` here.)*

## 🔀 The path of a request

```text
Browser → proxy.ts (session refresh, NOT security) → app/…/page.tsx (RSC)
  → features/x/queries.ts (auth + zod) → lib/domain/* → lib/server/* → Supabase → render

<form action> → features/x/actions.ts (auth → zod → domain → persist → revalidate)

MCP → Bearer → token hash → scope → zod → /api/mcp (HTTP) | pnpm mcp (stdio)
  → SAME src/lib/mcp/dispatcher.ts (audit_log + idempotency_key + dry_run)
  → lib/domain/* → lib/server/* → Postgres (RLS)
```

## ⚖️ MCP-first / single domain (non-negotiable)

- **Every business rule lives in `src/lib/domain/*`** as pure functions + shared zod
  schemas. `/api/mcp`, `pnpm mcp` and Server Actions only validate/transport and call
  it; none of them recalculates totals, pairs refunds or decides what a transfer is.
- **One MCP dispatcher** (`src/lib/mcp/*`) shared by the route handler and the stdio
  entrypoint. It owns `audit_log` (every call), `idempotency_key` (mandatory on
  writes, unique per tool) and `dry_run` (validates and previews without persisting).
- **Supabase access only in `src/lib/server/*`.** `service_role` is server-only; RLS
  is the second barrier (owner policy `auth.uid() = owner_id` on every table).
- **The domain is testable in milliseconds** with in-memory fixtures: golden numbers
  in `tests/fixtures/financeiro/` (never `/home/ec2-user/financeiro` in tests/CI).

## 🔁 Internal transfers (first-class entity)

- A transfer is a row in `transfers` **plus exactly two legs** in `transactions`
  (`out` on `from_account_id`, `in` on `to_account_id`), same `amount_cents`, same
  `transfer_id`, different accounts — created/edited/deleted atomically.
- Transfer legs have `transfer_id IS NOT NULL` ⇒ **never enter realized in/out or
  category totals**; they never change net worth, only the distribution between
  accounts. A refund flag is not allowed on a transfer leg.
- Realized rules in `lib/domain/realized.ts`: exclude `transfer_id IS NOT NULL`, and
  exclude `is_refund = true` (refunds count only through pairing with the purchase:
  `refund_of_id`). Pending refunds stay visible.
- Available balance = cash + C6 + daily liquidity (CDB). Cards and POD are out.

## 📏 Where each kind of code lives

| Kind | Location | Why |
| --- | --- | --- |
| Business rule | `src/lib/domain/` | pure, isolated, no Next/Supabase |
| Shared zod schema | `src/lib/domain/` | one contract for UI + MCP |
| MCP tool/dispatcher | `src/lib/mcp/` | tools → zod → domain → persist |
| SQL / Supabase query | `src/lib/server/` | swappable without touching domain |
| Server Action | `features/x/actions.ts` | write entrypoint, auth + validation |
| Query (read) | `features/x/queries.ts` | read entrypoint, auth + authz |
| Route component | `app/…/page.tsx` | layout + composition only |
| Env / clients | `src/lib/server/` | single boot point (`env.ts`) |
| Design token | `app/globals.css` | single source of the Matrix theme |

## 🧪 Testability

`domain/` imports neither Next nor Supabase: instantiate with fixtures in memory and
test in 5ms (`computeRealized(transactions, range).leftOverCents === 211_751`).

## 🚫 STRUCTURAL ANTI-PATTERNS

| ❌ | ✅ |
| --- | --- |
| `src/utils/`, `src/services/`, `src/models/` | `features/<domain>/` + `src/lib/domain/` |
| Business logic in `page.tsx` | `page.tsx` delegates to query/domain |
| Rule recomputed in an MCP tool or Server Action | call `src/lib/domain/*` |
| Supabase client imported in a Server Component | via `features/x/queries.ts` |
| Transfer leg counted in realized | filter `transfer_id IS NOT NULL` |
| Inline CSS / hex literals | [DESIGN.md](./DESIGN.md) tokens |
| `features/a` importing `features/b` | `shared/` or promote to `lib/domain` |
| Route handler/action touching Supabase directly | via `queries.ts` / `lib/server` |

## 🧭 Complementary: Node.js

Plain Node.js enters **only** for the MCP stdio entrypoint (`pnpm mcp`), batch CLI
(import, tokens) and cron. See [node.md](./stacks/node.md).
