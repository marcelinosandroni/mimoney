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

## Current phase: 0 — Bootstrap

> Status: 🟡 in progress. Source: `/home/ec2-user/.hermes/shared/plans/mimoney-plan.md`
> §8. Each task ≤ 1h; acceptance criteria written before the code.
> Write task files with `node SDD/SKILLS/create-task/create-task.mjs 0 <n> "<title>"`.

### Tasks

- [x] **TASK-0.1** — Repo `/home/ec2-user/mimoney` with `create-sdd-ai-stack mimoney`; Node 22 via `.nvmrc` + `engines`; pnpm; initial commit — `node -v` = v22.x, `pnpm install` exit 0, `SDD/` present *(commit 64a7b84)*
- [x] **TASK-0.2** — SDD docs: `APP-STACK.md` (Next 16 + Supabase + `stacks/supabase.md`), `APP.md`, `ROADMAP.md`, `PLAN.md`, `ARCHITECTURE.md` (single domain + transfers), `check-docs` + `check-context` green
- [x] **TASK-0.3** — Tooling and env: scripts (`lint`, `typecheck`, `test`, `test:e2e`, `build`, `mcp`, `mcp:smoke`), Biome, strict tsconfig, `src/lib/server/env.ts` (zod), `.env.example`, `.gitignore` — `pnpm lint && pnpm typecheck` exit 0; boot fails with a clear error when a required env is missing
- [x] **TASK-0.4** — Matrix theme base: `[data-theme="matrix"]` tokens, Manrope + JetBrains Mono, dark-only, layout shell — screenshot 390/1440 with `#000` background and zero off-token colours — evidence `docs/evidence/run-task-0.4/` (DOM audit 0 violations, pixel audit 0 violations, 56 e2e green)
- [x] **TASK-0.5** — Provision infra: GitHub repo `marcelinosandroni/mimoney` (private), Supabase project `mimoney` (`sxepnbsjhcpapbjkfgao`, `sa-east-1`), Vercel project `mimoney` (`prj_8E0QrigwuHLWPxYWVgM0TgJNq7OU`, framework nextjs, Node 22.x, Git conectado) — `mimoney.vercel.app` está ocupado por terceiro, produção inicial em **`mimoney-orcin.vercel.app`** (domínio próprio pendente do dono); secrets em `.env.local` (ignored), GitHub secrets e Vercel env; `supabase link` ok — evidence `docs/evidence/run-task-0.5/`
- [ ] **TASK-0.6** — CI (lint → typecheck → test → build) + `/api/health` querying the DB — Actions green on `main`; `GET /api/health` → 200 `{"db":"ok"}` on preview

After Phase 0: Phases 1–7 follow ROADMAP.md and the plan §8 (44 tasks total; 29 in
the MVP = Phases 0–3). Add each task here only when its phase starts.

### Phase exit criteria
- [ ] Every task `[x]` with the test evidence pasted
- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm build` green
- [ ] `pnpm exec playwright test` green against the production build
- [ ] `SDD/docs/CHANGELOG.md` updated
- [ ] `SDD/specs/history/phases/phase-0-<name>.md` written
- [ ] SemVer tag created

### How to use this file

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
