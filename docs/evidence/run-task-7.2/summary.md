# TASK-7.2 — Deploy de produção na Vercel + migrations + smoke

Date: 2026-12-18 (UTC) · Repo: `/home/ec2-user/mimoney` · Commit deployed: `254f4b9` on `main` (pushed to origin)

## Deploy

| Item | Value |
| --- | --- |
| Project | `marcelinosandronis-projects/mimoney` |
| Deployment | `dpl_284zw2eJAYa7g1zGbDgUB8NLVgos` (`mimoney-rktjo56gm-marcelinosandronis-projects.vercel.app`) |
| Production URL | <https://mimoney-orcin.vercel.app> (alias attached; `mimoney.vercel.app` is third-party) |
| Status | `READY` (production), Node 22.x, pnpm |
| Command | `vercel --prod --yes` → exit 0, "Production URL: https://mimoney-orcin.vercel.app" |

Confirmed the alias serves the TASK-7.1 calendar-glyph fix: production CSS
`/_next/static/immutable/chunks/0oybgp8ogy25b.css` contains `%232fbf60`
(inline SVG picker glyph).

## Supabase migrations (remote production)

`supabase migration list --linked` → target project `mimoney`
(`sxepnbsjhcpapbjkfgao`), **11/11 local migrations matched remote**:

```
20261218120000 20261218120500 20261218120510 20261218120520
20261218121000 20261218121500 20261218130000 20261218140000
20261218141000 20261218150000 20261218150100
```

## Smoke (production, post-deploy)

| Check | Command | Result |
| --- | --- | --- |
| Health | `GET /api/health` | `200 {"db":"ok"}` |
| Login page | `GET /login` | `200` |
| Protected route (anônimo) | `GET /lancamentos` | `307 → /login?next=%2Flancamentos` |
| Magic-link login real | `admin.generateLink(magiclink)` → `GET /auth/callback?token_hash=…` | `307 → /`, 1 session cookie set |
| Rotas pós-login | `GET /`, `/lancamentos`, `/previsao`, `/salario`, `/contas`, `/importar`, `/config` com cookie de sessão | **7/7 `200`** (h1 esperado: "Seu realizado em números", "Lançamentos", "Previsão até 31/12", "Salário líquido", "Contas e dívidas", "Importar extratos", "Configurações e MCP") |
| Golden + tema | `GET /` autenticado | contém `1.892,56` e `data-theme="matrix"` |
| MCP produção `initialize` | `POST /api/mcp` (Bearer token read temporário) | `200` — `serverInfo {"name":"mimoney","version":"1.0.0"}` |
| MCP produção `tools/list` | idem | `200` — 5 tools de leitura (`get_balance`, `list_transactions`, `get_realized`, `get_forecast`, `list_bills`) |
| MCP produção `get_balance` | `tools/call get_balance {"date":"2026-12-18"}` | `200` — `availableCents: 189256`, `availableBrl: "R$ 1.892,56"`, `isError` ausente |
| Revogação do token de smoke | `pnpm mcp:token revoke prod-smoke-t72b` | token temporário revogado; chamada seguinte → `401` |

No production data was written (read-only smoke; temporary MCP token revoked).
