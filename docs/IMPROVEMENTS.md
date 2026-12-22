# MiMoney — backlog priorizado de melhorias

Auditoria de 22/12/2026 (ver `docs/evidence/verify-2026-12-22.md`). Prioridade por
impacto × risco; esforço: **P** ≤ 1 dia, **M** 2–4 dias, **G** ≥ 1 semana.

## P1 — próximo ciclo

| # | Melhoria | Por quê | Esforço |
|---|----------|---------|---------|
| 1 | **Promover `develop` → `main` (prod)** após aprovação do dono | Prod (`main 648bc58`) está sem o assistente com escrita completa e sem o dashboard TDAH/gráficos que já rodam em dev | P |
| 2 | **Tela `/orcamentos`** (lista/cria/edita/apaga orçamento por categoria/mês + barra de progresso gasto/limite) | `budgets` já existe no banco (RLS + trigger) e a IA já cria orçamento, mas não há UI para ver o quanto foi gasto do limite | M |
| 3 | **Alertas de vencimento** (contas a pagar vencendo hoje/atrasadas) no dashboard + resumo no assistente | Hoje a conta atrasada só aparece se o usuário abrir `/contas`; TDAH pede "próximo passo" já visível | P |
| 4 | **Rate limit + custo por usuário no `/api/assistant`** (ex.: 30 req/h por owner, 429 com retry-after) | Endpoint de IA sem limite; uma conta ou script pode queimar a cota do OpenCode Go | P |
| 5 | **Observabilidade mínima**: Sentry (ou OTLP) para erros do servidor + log estruturado com `x-request-id` | Hoje só há `console.error`; falha de IA/RLS só aparece nos logs da Vercel | M |

## P2 — depois do P1

| # | Melhoria | Por quê | Esforço |
|---|----------|---------|---------|
| 6 | **Importação OFX** (além do CSV atual) | Bancos brasileiros exportam OFX; CSV cobre só o fluxo atual | M |
| 7 | **Parcelas/parcelamento** (compra em N× gera N lançamentos previstos) e recorrência semanal/quinzenal | `bills.recurrence` só tem `monthly`/`none`; compras parceladas são digitadas à mão | M |
| 8 | **Notificações** (e-mail/Web Push de conta vencendo e resumo semanal) | Sem canal ativo o usuário precisa lembrar de abrir o app | G |
| 9 | **CSP + nonce** e revisão de headers (hoje só hardening básico) | `next.config.ts` agora cobre `/api/*` com nosniff/frame/referrer/permissions; falta CSP | M |
| 10 | **Deploy contínuo de dev**: workflow que builda `develop` e re-aponta o alias `mimoney.dev` | Hoje o alias é manual (`vercel alias set`); dev fica preso a um deployment antigo | P |
| 11 | **Teste E2E da escrita da IA no CI** (script `scripts/assistant-write-e2e.mjs` com base URL de preview) | Hoje só roda manual; regressão em tool calling passaria batido | M |
| 11b | **Retry/backoff antes de cachear fallback de insights** | Uma falha transitória da IA (cold start) prende `insightsSource=rules` por 2 min (`INSIGHTS_CACHE_FAILURE_TTL_MS`) | P |

## P3 — melhorias contínuas

| # | Melhoria | Por quê | Esforço |
|---|----------|---------|---------|
| 12 | **PWA offline** (service worker, cache do shell, instalável) | Manifest e ícones já existem; falta offline real | M |
| 13 | **Auditoria de acessibilidade** (axe-core no CI, teclado nos gráficos SVG, `aria-label` nos donuts/sparklines) | Testes atuais cobrem alvo 44px e tamanho de fonte, não leitor de tela | P |
| 14 | **Histórico/memória de conversa no assistente** e streaming da resposta | Cada pergunta hoje é isolada; respostas longas aparecem de uma vez | M |
| 15 | **Onboarding guiado com dados de exemplo opcionais** e edição do perfil no `/config` | 2º usuário cai no onboarding correto, mas não vê exemplo do que fazer depois | P |
| 16 | **Global error boundary** (`src/app/global-error.tsx`) e página de erro amigável | `(app)/error.tsx` cobre o app; falha no layout raiz ainda mostra erro do Next | P |

## Quick wins já aplicados (dev)

- Assistente com escrita completa (tool calling RLS) mergeado em `develop`.
- Dashboard/assistente com foco TDAH + sparklines/donut mergeados em `develop`.
- CI roda em PR/push de `develop` (antes só `main`).
- Headers de segurança + `X-Robots-Tag: noindex` em todas as rotas, inclusive `/api/*`.
- `robots.txt` com `Disallow: /` (app financeiro privado).
- `biome` ignora `.worktrees/` e `.worktrees/` no `.gitignore` (lint local volta a passar).
