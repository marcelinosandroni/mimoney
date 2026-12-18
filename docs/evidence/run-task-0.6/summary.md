# TASK-0.6 — CI e `/api/health` consultando o banco

Data: 18/12/2026 · Repo: `/home/ec2-user/mimoney` · Branch: `main`

## Entregue

- `.github/workflows/ci.yml` — GitHub Actions com pnpm 12.15.0 + Node 22 (`.nvmrc`):
  `pnpm install --frozen-lockfile` → `lint` → `typecheck` → `test` → `build`.
  Env do build vem dos repository secrets (nada inline).
- `GET /api/health` (`src/app/api/health/route.ts`) — rota dinâmica (`connection()`)
  que chama `rpc('health_check')` via service_role:
  `200 {"db":"ok"}` quando o Postgres responde; `503 {"db":"error"}` quando não
  (sem vazar erro/connection string).
- `supabase/migrations/20261218120000_health_check.sql` — `public.health_check()`
  (`stable`, `set search_path = pg_catalog`), executável só por `service_role`
  (anon → 401 `permission denied`), aplicada com `supabase db push --remote`.
- `src/lib/server/supabase/admin.ts` (client service_role, `server-only`),
  `src/lib/server/health.ts` (probe testável + resposta), `tests/unit/health.test.ts`.
- `biome.json` ignora `.vercel/`, `supabase/.temp/` e `supabase/config.jsonc`
  (gerados pela CLI; antes quebravam `pnpm lint` local).

## Evidência

| Check | Resultado |
|---|---|
| `pnpm lint` | exit 0 (66 arquivos) |
| `pnpm typecheck` | exit 0 |
| `pnpm test` | 5 arquivos / 29 testes passam |
| `pnpm build` | exit 0; `/api/health` aparece como `ƒ (Dynamic)` |
| `curl localhost:3199/api/health` (`pnpm start`) | `200 {"db":"ok"}` |
| `rpc health_check` com service_role (REST) | `200 "ok"` |
| `rpc health_check` com anon (REST) | `401 permission denied for function health_check` |
| CI no PR #1 | run `50287310617` — success (install, lint, typecheck, test, build) |
| CI em `main` (commit `ad9c4fc`) | run `50287481495` — success |
| Preview PR #1 `/api/health` | `200 {"db":"ok"}` (`vercel curl`, bypass revogado depois) |
| Produção `https://mimoney-orcin.vercel.app/api/health` | `200 {"db":"ok"}` (deploy `dpl_J3AhfYgQmHKXgysXCigF4u5fmn2t`, sha `ad9c4fc6`) |
| Proteção Vercel | `protectionBypass` de volta a `count: 0`; preview segue 302 (SSO) |

## URLs

- PR: https://github.com/marcelinosandroni/mimoney/pull/1
- Actions (main): https://github.com/marcelinosandroni/mimoney/actions/runs/50287481495
- Preview: https://mimoney-git-task-06-ci-health-marcelinosandronis-projects.vercel.app (protegido por SSO)
- Produção: https://mimoney-orcin.vercel.app/api/health
