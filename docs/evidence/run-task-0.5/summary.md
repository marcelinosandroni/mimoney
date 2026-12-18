# TASK-0.5 — Provision GitHub, Supabase sa-east-1 e Vercel do mimoney

Repositório: `/home/ec2-user/mimoney` · branch `main` · commit desta task: `git log -1`

## Critério (PLAN.md §TASK-0.5)

> `gh repo view mimoney` ok; `supabase projects list` mostra `mimoney` sa-east-1;
> `vercel project ls` mostra `mimoney`.

## Recursos criados (sem segredos neste arquivo)

| Recurso | Identificador | Detalhe |
| --- | --- | --- |
| GitHub repo | `marcelinosandroni/mimoney` | private, default branch `main`, 5 commits (último desta task), remote `origin` |
| Supabase project | `mimoney` — ref `sxepnbsjhcpapbjkfgao` | org `Marcelino Sandroni` (`diwnjeicqequqhzpejji`), region **sa-east-1**, ACTIVE_HEALTHY |
| Supabase link | `supabase/config.jsonc` + `supabase/.gitignore` | `supabase link --project-ref sxepnbsjhcpapbjkfgao` ok (production); config commitado; `.temp` gitignored |
| Vercel project | `mimoney` — `prj_8E0QrigwuHLWPxYWVgM0TgJNq7OU` | team `marcelinosandronis-projects`; framework `nextjs`, Node `22.x`, Git conectado a `marcelinosandroni/mimoney` (branch `main`) |
| Vercel deployment | `dpl_3DmBwF9XtzTAmZ5Uo3oJSweJqjkU` (1º) e redeploy após `--framework nextjs` | produção: **https://mimoney-orcin.vercel.app** (`/` 200, `/app` 200) |

> **`mimoney.vercel.app` está ocupado por terceiro** (responde 307 → `/dashboard` de outro app);
> `vercel alias set ... mimoney.vercel.app` falha. O domínio default do projeto é
> **`mimoney-orcin.vercel.app`**. Domínio próprio continua pendente de decisão do dono (§9).
> `NEXT_PUBLIC_SITE_URL` (production) = `https://mimoney-orcin.vercel.app`.

## Secrets (fora do repo)

- `.env.local` (gitignored, chmod 600, local): `NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ALLOWED_EMAIL`
  (`marcelino.sandroni@gmail.com`), `NEXT_PUBLIC_SITE_URL=http://localhost:3000`;
  DB password só como comentário (`SUPABASE_DB_PASSWORD`) — nunca commitado.
- GitHub repo secrets (`gh secret list`): `NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ALLOWED_EMAIL`.
- Vercel env vars (production, preview, development): as 4 acima +
  `NEXT_PUBLIC_SITE_URL` (production `https://mimoney-orcin.vercel.app`,
  development `http://localhost:3000`). Anon key como `config` (`NEXT_PUBLIC_`),
  service_role/allowlist como `secret`.
- `git check-ignore .env.local` → `.gitignore:14:.env*.local`; scan de segredos em
  arquivos rastreados (`eyJhbGciOi`, `sb_secret_`, `sb_publishable_`) → 0 hits.

## Evidência (comandos reais)

```text
$ gh repo view marcelinosandroni/mimoney --json name,url,visibility,defaultBranchRef,isEmpty
{"defaultBranchRef":{"name":"main"},"isEmpty":false,"name":"mimoney",
 "url":"https://github.com/marcelinosandroni/mimoney","visibility":"PRIVATE"}

$ supabase projects list --output json
… "name":"mimoney","region":"sa-east-1","status":"ACTIVE_HEALTHY",
  "ref":"sxepnbsjhcpapbjkfgao","organization_id":"diwnjeicqequqhzpejji" …
(existentes consigport-stg / supabase-marcelino-sandroni intactos)

$ vercel project ls
mimoney   https://mimoney-orcin.vercel.app   2026-12-18T11:24:22.667Z   22.x

$ curl -s -o /dev/null -w "%{http_code}" https://mimoney-orcin.vercel.app/
200        (https://mimoney-orcin.vercel.app/app → 200)

$ pnpm env:check   (com .env.local real, Node v22.24.0)
exit 0

$ supabase link --project-ref sxepnbsjhcpapbjkfgao --yes
{"project_ref":"sxepnbsjhcpapbjkfgao","target":{"kind":"linked","project_name":"mimoney",
 "environment":"production"}}
```

Pendências naturais (fora do escopo desta task): `/api/health` e CI são a TASK-0.6;
`/login` vem na Fase 2. Deployment Protection (`vercel_authentication`) segue ativa no
team — URLs de deployment exigem auth; o alias de produção responde público.
