# 🗺️ ROADMAP

> The macro view. **Don't work from this** — use [`PLAN.md`](./PLAN.md) for the task
> at hand.

> **MVP deliverable = Phases 0–3** (bootstrap, domain/DB, realized + dashboard with
> golden numbers, MCP read-only over the real ledger). Phases 4–7 finish the product.
>
> **Status:** 🎉 **v1.0.0 shipped (2026-12-18)** — all 8 phases closed, 44/44 tasks.
> Production: <https://mimoney.marcelinosandroni.com> (custom domain on Vercel; legacy alias `mimoney-orcin.vercel.app` kept live).

## ✅ Closed

| Phase | Name | What it changed | Archive |
| --- | --- | --- | --- |
| 0 | Bootstrap | Repo, SDD docs, tooling/env, Matrix theme base, Supabase/GitHub/Vercel infra, CI + `/api/health` | [`phase-0-bootstrap.md`](./history/phases/phase-0-bootstrap.md) |
| 1 | Domain + database | Migrations, transfers schema, RLS, pure domain (realized, refunds, balance, transfers, forecast, payroll) with golden-number fixtures | [`phase-1-domain-database.md`](./history/phases/phase-1-domain-database.md) |
| 2 | Realized + dashboard | Idempotent CSV import, single-user login, dashboard with golden numbers, transaction CRUD, refund/transfer UI | [`phase-2-realized-dashboard.md`](./history/phases/phase-2-realized-dashboard.md) |
| 3 | MCP read-only (MVP) | Scoped tokens, `/api/mcp` + stdio, 5 read tools over the domain, audit log, Hermes registration | [`phase-3-mcp-readonly.md`](./history/phases/phase-3-mcp-readonly.md) |
| 4 | MCP write | Idempotency + `dry_run`, CRUD, bills, transfers, import and payroll tools (14 tools total) | [`phase-4-mcp-write.md`](./history/phases/phase-4-mcp-write.md) |
| 5 | Forecast + payroll UI | `/previsao` with scenarios, `/salario` with payroll history | [`phase-5-forecast-payroll-ui.md`](./history/phases/phase-5-forecast-payroll-ui.md) |
| 6 | Bills, import, config UI | `/contas`, `/importar` with dedupe + reconciliation, `/config` + MCP token management | [`phase-6-bills-import-config-ui.md`](./history/phases/phase-6-bills-import-config-ui.md) |
| 7 | Design, deploy, QA, handoff | Final Matrix pass + visual QA, production deploy, dogfood, README/CHANGELOG, tag `v1.0.0` | [`phase-7-design-deploy-qa.md`](./history/phases/phase-7-design-deploy-qa.md) |

## 🧭 Planned

_(none — v1.0.0 is the first complete release; see `CHANGELOG.md` "Not in scope for 1.0")_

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
