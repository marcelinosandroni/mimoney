# Phase 7 — Design, deploy, QA, handoff (CLOSED 2026-12-18)

Status: ✅ closed · 4/4 tasks · release `v1.0.0`

| Task | Result | Commit(s) |
| --- | --- | --- |
| TASK-7.1 | Final Matrix pass on every route + `visual-qa` at 390/1440 → `docs/visual-qa.md` + `docs/evidence/visual-qa/report.json` (14 shots, 0 off-token colours, 0 overflow, 0 findings); date/month picker glyphs on the green token (`254f4b9`) | `a93b9d6` `f85f6c0` `1b4c361` `254f4b9` |
| TASK-7.2 | Production deploy on Vercel from `main`: `dpl_284zw2eJAYa7g1zGbDgUB8NLVgos` (commit `254f4b9`) at <https://mimoney-orcin.vercel.app>; remote migrations 11/11 matched (`supabase migration list --linked`); smoke: `/api/health` → `200 {"db":"ok"}`, 7/7 authed routes `200`, prod MCP `get_balance(2026-12-18)` → `189256`; evidence `docs/evidence/run-task-7.2/summary.md` | `ba2ae9a` |
| TASK-7.3 | `dogfood` exploratory QA on production: 24 checks (`docs/dogfood.md`, `docs/evidence/run-task-7.3/`, 0 console/HTTP errors); 4 bugs found and fixed (`517627d`): out-of-range page → error boundary (count + clamp to last page), category×direction mismatch accepted by the manual form, transfer-leg edit rendered a useless form, e2e `.kicker` 11px exemption; redeployed `dpl_9KvZAHTSYam6E52A7SF8jHHUZqeY`; zero open P0/P1 (one P2 UX: category select lists both directions) | `517627d` `c9d1554` |
| TASK-7.4 | Handoff: `README.md` (reproducible setup + MCP reference: URL, Bearer, 14 tools, JSON-RPC examples, audit/idempotency, errors), `CHANGELOG.md` (+ `SDD/docs/CHANGELOG.md` symlink), closed `PLAN.md`/`APP.md`/`ROADMAP.md`, phase archive, gate green (`lint 0`, `typecheck 0`, `test` 485 passed / 23 skipped / 34 files, `build 0`), annotated tag `v1.0.0` aligned to the final release commit and pushed | handoff commit + tag `v1.0.0` |

## Exit criteria

- [x] Every task `[x]` with evidence (44/44 across phases 0–7)
- [x] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` exit 0
- [x] Visual QA 0 findings (`docs/visual-qa.md`)
- [x] Dogfood report in `docs/dogfood.md`, zero open P0/P1
- [x] Production recorded: <https://mimoney-orcin.vercel.app>
- [x] Owner decision recorded as open: custom domain (no code assumes one)
- [x] `CHANGELOG.md` updated, phases archived, tag `v1.0.0` created
