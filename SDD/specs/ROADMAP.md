# 🗺️ ROADMAP

> The macro view. **Don't work from this** — use [`PLAN.md`](./PLAN.md) for the task
> at hand.

> **MVP deliverable = Phases 0–3** (bootstrap, domain/DB, realized + dashboard with
> golden numbers, MCP read-only over the real ledger). Phases 4–7 finish the product.

## ✅ Closed

| Phase | Name | What it changed |
| --- | --- | --- |
| _(none yet)_ | | |

## 🧭 Planned

| Phase | Name | Problem it solves / outcome |
| --- | --- | --- |
| 0 | Bootstrap | Repo, SDD docs, tooling/env, Matrix theme base, Supabase/GitHub/Vercel infra, CI + `/api/health` |
| 1 | Domain + database | Migrations, transfers schema, RLS, pure domain (realized, refunds, balance, transfers, forecast, payroll, bills) with golden-number fixtures |
| 2 | Realized + dashboard | Idempotent CSV import, single-user login, dashboard with golden numbers, transaction CRUD, refund/transfer UI |
| 3 | MCP read-only (MVP) | Scoped tokens, `/api/mcp` + stdio, 5 read tools over the domain, audit log, Hermes registration |
| 4 | MCP write | Idempotency + `dry_run`, CRUD, bills, transfers, import and payroll tools |
| 5 | Forecast + payroll UI | `/previsao` with scenarios, `/salario` with payroll history |
| 6 | Bills, import, config UI | `/contas`, `/importar` with dedupe + reconciliation, `/config` + MCP token management |
| 7 | Design, deploy, QA | Final Matrix pass + visual QA, production deploy, dogfood, handoff/tag `v1.0.0` |

---

## 🧭 How this roadmap talks to the PLAN

```text
ROADMAP.md   →  macro, the phases and their problems     (vision)
    ↓
PLAN.md      →  this week                 (one task at a time)
    ↓
tasks/       →  this task, in detail      (micro-steps)
    ↓
commit       →  this task, one step       (evidence)
```

> Rule: **no task enters the PLAN without existing in the ROADMAP** (even as a single
> line).
