# 🎯 PLAN (the brain of the project)

> 🛑 **FIXED RULE (AI agent, READ THIS BEFORE YOU CODE):**
> The developer has ADHD, time blindness, and zero patience for junk.
> The tasks HERE must be **microscopic**.
> If a task takes more than 1 hour, **SPLIT IT IN TWO**.
> Never skip a step. Never start step 2 without testing and committing step 1.
> Update statuses rigorously at the end of every prompt: `[ ]` (To Do), `[-]` (In
> Progress), `[x]` (Done).

> **There is exactly ONE task `[-]` at any moment.** If there are two, the agent stopped
> wrong.

> **The first task is not a feature.** It is replacing the placeholders with the real
> product: `APP.md`, the `DESIGN.md` tokens, and the first vertical slice. A scaffold
> with `[YOUR APP NAME]` still in it is a placeholder with a build script.

---

## Status: ✅ v1.0.0 shipped — 2026-12-18

> **All 8 phases (0–7) are closed — 44/44 tasks done.** Release tag `v1.0.0`.
> Source: `/home/ec2-user/.hermes/shared/plans/mimoney-plan.md` §8 (v2).
>
> - **Production:** <https://mimoney-orcin.vercel.app> (Vercel project `mimoney`,
>   team `marcelinosandronis-projects`, deployed from `main`; last deploy
>   `dpl_9KvZAHTSYam6E52A7SF8jHHUZqeY` from commit `517627d`, 2026-12-18).
>   Supabase remote: 11/11 migrations matched (`supabase migration list --linked`).
> - **Health:** `GET /api/health` → `200 {"db":"ok"}`.
> - **Backend:** Supabase `mimoney` (`sxepnbsjhcpapbjkfgao`, `sa-east-1`), 11
>   migrations + fixtures seeded (`pnpm import:fixtures`).
> - **MCP:** `POST https://mimoney-orcin.vercel.app/api/mcp` — 14 tools (5 read +
>   9 write); read token lists 5, write token lists 14; `get_balance(2026-12-18)`
>   = `189256` (R$ 1.892,56).
> - **⚠️ Open decision (owner): custom domain.** `mimoney.vercel.app` belongs to a
>   third party; `mimoney.com.br` and `mimoney.app` are taken. Candidates:
>   `mimoney.com`, `mimoney.io`, `mimoney.finance`, `usemimoney.com.br`. No code
>   assumes a custom domain — `NEXT_PUBLIC_SITE_URL` is the single switch.
>
> Phase records: `SDD/specs/history/phases/phase-0…7-*.md`.
> Feature history: `CHANGELOG.md`. Setup + MCP reference: `README.md`.

---

## Phase 0 — Bootstrap ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-0.1 | Repo `/home/ec2-user/mimoney` from `create-sdd-ai-stack`, Node 22 (`.nvmrc` + `engines`), pnpm, initial commit | `64a7b84` |
| TASK-0.2 | SDD docs: `APP-STACK.md`, `APP.md`, `ROADMAP.md`, `PLAN.md`, `ARCHITECTURE.md`, `stacks/supabase.md` | `04b1808` |
| TASK-0.3 | Tooling/env: scripts, Biome, strict tsconfig, `src/lib/server/env.ts` (zod), `.env.example`, `.gitignore` | `f76990b` |
| TASK-0.4 | Matrix theme base: tokens, Manrope + JetBrains Mono, dark-only, layout shell — DOM + pixel audit 0 violations | `fd5e1c9` |
| TASK-0.5 | Infra: GitHub `marcelinosandroni/mimoney`, Supabase `mimoney` `sxepnbsjhcpapbjkfgao` `sa-east-1`, Vercel `mimoney` → `mimoney-orcin.vercel.app` (domain pending owner) | `19ff57f` `95d3981` `460d25f` |
| TASK-0.6 | CI `lint → typecheck → test → build`; `GET /api/health` DB probe → `200 {"db":"ok"}` | `fde6eea` `ad9c4fc` `a6c8ee8` |

## Phase 1 — Domain + database ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-1.1 | Fixtures in `tests/fixtures/financeiro/` + `SHA256SUMS` + guard test (never reads `~/financeiro`) | `ba79f55` `bfb275f` `cbf6e23` |
| TASK-1.2 | Core migrations (`accounts`, `categories`, `transactions`, `bills`, `import_batches`, `payroll_*`), money `bigint` cents | `5ea1b22` `628d7d8` |
| TASK-1.3 | Transfers schema: `transfers` + `transactions.transfer_id` + two-leg constraints | `81e8f0c` |
| TASK-1.4 | RLS on every table, owner policies, allowlist; anon key reads 0 rows | `b31fcca` |
| TASK-1.5 | `lib/domain/realized.ts` → 10.247,00 / 8.129,49 / 2.117,51 / 110 entries (§3.13) | `bc1fe5f` |
| TASK-1.6 | `lib/domain/refunds.ts` — pairing by `refund_of_id`; 429,45 paired, 180,00 pending, 609,45 total | `80cc948` `88f0632` |
| TASK-1.7 | `lib/domain/balance.ts` → 1.892,56 (cash 1.891,17 + C6 1,39); POD 26,81 outside | `60eddf6` |
| TASK-1.8 | `lib/domain/transfers.ts` — neutral two-leg pairs (CDB apply/redeem, cash↔C6) | `ce001ad` `9a191ce` |
| TASK-1.9 | `lib/domain/forecast.ts` → 7.915,49; arroz −60/−100 → 7.855,49 / 7.815,49 | `3f4b406` |
| TASK-1.10 | `lib/domain/payroll.ts` — INSS/IRRF 2026 → 2.422,93 (no dental 2.444,14; simplified 2.485,63) | `40f932b` |
| TASK-1.11 | Shared zod schemas + `bills.ts` parser (`contas.csv` → 37 items) | `e779286` |

## Phase 2 — Realized + dashboard ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-2.1 | Caixa/Alelo CSV parsers + `external_hash` sha256 dedupe (2nd import → 0 inserted, N duplicates) | `500a0a5` |
| TASK-2.2 | `pnpm import:fixtures` idempotent seed + `import_batches` + golden assertions (110 / 10.247,00 / 8.129,49) | `1702b31` |
| TASK-2.3 | `/login` single-user magic link + allowlist + route protection | `d8fd988` `261a256` |
| TASK-2.4 | `/` dashboard: KPIs, daily series, categories → 1.892,56 / 10.247,00 / 8.129,49 / 2.117,51 (E2E) | `4cde146` `3a521da` |
| TASK-2.5 | `/lancamentos`: list, filters (period/account/category/direction), CRUD via Server Actions | `e9c6216` `bf946b0` |
| TASK-2.6 | Refund badges (paired/unpaired/voided) + transfer badge; KPIs ignore transfers | `0feca16` `d2ec6f1` |

## Phase 3 — MCP read-only (MVP) ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-3.1 | `mcp_tokens` + `pnpm mcp:token create\|list\|revoke` — sha256-only, `mm_` prefix, scopes `read\|write\|admin` | `fa90472` |
| TASK-3.2 | `/api/mcp` Streamable HTTP (stateless, POST only) + Bearer + scope check — 401/403 | `0bc9096` |
| TASK-3.3 | 5 read tools: `get_balance`, `list_transactions`, `get_realized`, `get_forecast`, `list_bills` | `69f750d` |
| TASK-3.4 | stdio `pnpm mcp` + `pnpm mcp:smoke` (initialize → tools/list → get_balance = 189256) | `075fa0c` |
| TASK-3.5 | `audit_log` per call (sanitized params, `result_summary`, token, dry_run, idempotency_key) | `734603d` `6b32516` |
| TASK-3.6 | `mcp_servers.mimoney` in `~/.hermes/profiles/dev/config.yaml`; real `get_balance` → 189256 | config (out of repo), verified via `tool_call` |

## Phase 4 — MCP write ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-4.1 | Write infra: scope write, `idempotency_key` (8..128), `mcp_idempotency`, `dry_run`; HTTP 400 `-32602` / 409 `-32009` | `a6be966` `46dd4e1` |
| TASK-4.2 | `create_transaction`, `update_transaction`, `delete_transaction` (+ unit + local Postgres integration) | `8922644` `5f33a21` |
| TASK-4.3 | `upsert_bill`, `mark_bill_paid` (`bill:<id>:<YYYY-MM>`), `link_refund` | `f294660` `a0cc824` |
| TASK-4.4 | `create_transfer` — atomic 2-leg pair via RPC, neutral in realized | `2ac6312` |
| TASK-4.5 | `import_extrato` (dedupe + dry-run preview) and `compute_payroll` → 242293 | `abd5713` |

## Phase 5 — Forecast + payroll UI ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-5.1 | `/previsao`: daily table, waterfall, scenario toggles, VA/POD separate → 7.915,49 / 7.815,49 (E2E) | `9fa380c` `a954d09` |
| TASK-5.2 | `/salario`: payroll form + `payroll_runs` history → 2.422,93 (E2E) | `7cf6dd9` `d568b9c` |

## Phase 6 — Bills, import, config UI ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-6.1 | `/contas`: bills by status/priority + outside-cash panel (never in KPI) | `5b69172` |
| TASK-6.2 | Pay/receive creates one transaction + next monthly occurrence | `8c0a1fb` |
| TASK-6.3 | `/importar`: upload → preview → dedupe → batch report; §3.14 reconciliation | `7dfdb32` |
| TASK-6.4 | `/config`: accounts, categories, MCP tokens (create/revoke) + docs for the 14 tools | `605546c` |

## Phase 7 — Design, deploy, QA, handoff ✅ CLOSED

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-7.1 | Final Matrix pass on all routes + `visual-qa` 390/1440 → `docs/visual-qa.md`, `docs/evidence/visual-qa/report.json` (0 off-token colours, 0 findings); date/month picker glyphs on the green token (`254f4b9`) | `a93b9d6` `f85f6c0` `1b4c361` `254f4b9` |
| TASK-7.2 | Production deploy on Vercel + remote migrations (11/11 matched) + post-deploy smoke: `/api/health` → `200 {"db":"ok"}`, 7/7 authed routes `200`, prod MCP `get_balance` → 189256 (deploy `dpl_284zw2eJAYa7g1zGbDgUB8NLVgos`, commit `254f4b9`; evidence `docs/evidence/run-task-7.2/summary.md`) | deploy (Vercel) `ba2ae9a` |
| TASK-7.3 | `dogfood` exploratory QA on production: 24 checks (`docs/dogfood.md`, `docs/evidence/run-task-7.3/`); 4 bugs found and fixed (`517627d`): out-of-range page → error boundary (clamp to last page), category×direction mismatch accepted, transfer-leg edit form, e2e `.kicker` 11px exemption; zero open P0/P1 (one P2 UX: category select lists both directions) | `517627d` `c9d1554` |
| TASK-7.4 | Handoff: `README.md` (reproducible setup + MCP reference with 14 tools), `CHANGELOG.md`, closed PLAN/APP/ROADMAP, phase archive, annotated tag `v1.0.0` — gate `lint 0 / typecheck 0 / test 485 passed (23 skipped, 34 files) / build 0` | handoff commit + tag `v1.0.0` |

### Phase exit criteria (v1.0.0)

- [x] Every task `[x]` with test evidence (44/44)
- [x] `pnpm typecheck && pnpm lint && pnpm test && pnpm build` green (exit 0)
- [x] `pnpm exec playwright test` green against the production build
- [x] `CHANGELOG.md` updated (`SDD/docs/CHANGELOG.md` → symlink)
- [x] `SDD/specs/history/phases/phase-0…7-*.md` written
- [x] SemVer tag `v1.0.0` created (annotated) and pushed
- [x] Production URL recorded: <https://mimoney-orcin.vercel.app>
- [x] Open owner decision recorded: custom domain (see Status above)

### How to use this file (next release)

1. Create the phase block when the phase changes: `## Current phase: N — NAME`.
2. Tasks live under `### Tasks`, one per line, `[ ]` / `[-]` / `[x]`.
3. Mark `[-]` **before** starting. Mark `[x]` **after** you paste the green output.
4. When the phase closes, archive it in `history/phases/`, delete the finished task
   files, and tag the release.

---

## 📋 Delivery checklist (paste at the end of every task)

```markdown
**Evidence:**
- `pnpm typecheck` → exit 0
- `pnpm lint` → 0 errors
- `pnpm test` → N passed
- `pnpm build` → ✓ Compiled successfully
- `pnpm exec playwright test` → N passed

**Files touched:** (list them — max 5 per step)
**Commit:** `type(scope): description. (Agent: <Tool> - <Model>)`
```

Full gate and what each command proves: [`PREFLIGHT.md`](../PREFLIGHT.md).
