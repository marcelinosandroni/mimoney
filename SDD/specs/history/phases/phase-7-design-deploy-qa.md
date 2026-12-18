# Phase 7 — Design, deploy, QA, handoff (CLOSED 2026-12-18)

Status: ✅ closed · 4/4 tasks · release `v1.0.0`

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-7.1 | Final Matrix pass on every route + `visual-qa` at 390/1440 → `docs/visual-qa.md` + `docs/evidence/visual-qa/report.json` (14 shots, 0 off-token colours, 0 overflow, 0 findings) | `a93b9d6` `f85f6c0` `1b4c361` |
| TASK-7.2 | Production deploy on Vercel from `main`: `dpl_9TJV3PWRABzpUSiFyk9inuMs22gM` at <https://mimoney-orcin.vercel.app> (tree of `2ac6312`; earlier `dpl_BvGD5zTLJYZF8EdgMx4cwbnGnVoL`); remote migrations `150000/150100` up to date; smoke: `/api/health` → `200 {"db":"ok"}`, prod MCP `get_balance(2026-12-18)` → `189256`, write token `tools/list` → 14 tools | deploy (Vercel) |
| TASK-7.3 | `dogfood` exploratory QA on production + fixes: 15 checks (auth, health, 401/403/405, tools/list 5 vs 14, golden read, gate) in `docs/dogfood.md`; P1 coverage gaps fixed (`a954d09` previsao e2e, `d568b9c` salario e2e, `e51bb8f` contas e2e); zero open P0/P1 | `docs/dogfood.md` |
| TASK-7.4 | Handoff: `README.md` (reproducible setup + MCP reference: URL, Bearer, 14 tools, JSON-RPC examples, audit/idempotency, errors), `CHANGELOG.md` (+ `SDD/docs/CHANGELOG.md` symlink), closed `PLAN.md`/`APP.md`/`ROADMAP.md`, phase archive, gate green (`lint 0`, `typecheck 0`, `test 0` 485 passed / 23 skipped, `build 0`), annotated tag `v1.0.0` pushed | handoff commit + tag `v1.0.0` |

## Exit criteria

- [x] Every task `[x]` with evidence (44/44 across phases 0–7)
- [x] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` exit 0
- [x] Visual QA 0 findings (`docs/visual-qa.md`)
- [x] Dogfood report in `docs/dogfood.md`, zero open P0/P1
- [x] Production recorded: <https://mimoney-orcin.vercel.app>
- [x] Owner decision recorded as open: custom domain (no code assumes one)
- [x] `CHANGELOG.md` updated, phases archived, tag `v1.0.0` created
