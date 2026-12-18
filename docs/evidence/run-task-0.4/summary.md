# TASK-0.4 — Matrix theme base, fontes e shell dark-only

Repositório: `/home/ec2-user/mimoney` · branch `main` · commit desta task: ver `git log -1`

## Critério (PLAN.md §TASK-0.4)

> Matrix theme base: `[data-theme="matrix"]` tokens, Manrope + JetBrains Mono, dark-only,
> layout shell — screenshot 390/1440 com fundo `#000` e zero off-token colours.

## O que mudou

- `src/app/theme.css` — `@theme static` com os tokens Matrix (fundo preto, rampa verde
  `#39ff7a` / `#2fbf60` / `#1f8040`, erro `#ff6b6b`, zero azul) + bloco
  `[data-theme="matrix"]` restatando cada token de cor; fontes só Manrope + JetBrains Mono.
- `src/app/layout.tsx` — `data-theme="matrix"` fixo no `<html>` (SSR), sem script de boot;
  variáveis de fonte no `<html>`; Playfair removido.
- `src/shared/ui/theme-switcher.tsx` e `public/theme-init.js` — removidos (dark-only).
- `src/shared/lib/theme.ts` — contrato de um tema só (`THEME_IDS = ["matrix"]`).
- Shell: `src/app/(marketing)/layout.tsx`, `src/app/(marketing)/page.tsx`,
  `src/app/(app)/layout.tsx`, `src/components/site-header.tsx`,
  `src/components/site-footer.tsx` — pt-BR, tokens apenas, sem controle de tema.
- `src/app/globals.css`, `matrix-terminal.css`, `matrix-rain.css` — literais de carbon
  (`#c8f75a`, `rgba(186,243,54,…)`, `rgba(52,211,153,…)`, `#ffffff08`) trocados por tokens /
  rgba do verde Matrix; `html` pinta a própria superfície; grip do textarea removido
  (UA desenha `#999999`, fora da rampa).
- `src/app/manifest.ts`, `src/app/opengraph-image.tsx`, `src/app/icon.svg` — `#000000` +
  `#39ff7a` (literais são corretos nesses artefatos; Satori/OS não avaliam CSS).
- `SDD/DESIGN.md` — §2 tokens/tipografia e §7 tema atualizados para Matrix dark-only.

## Evidência

### Testes (todos exit 0)

| Checagem | Comando | Resultado |
| --- | --- | --- |
| lint | `pnpm lint` | `biome check .` → 62 files, 0 fixes |
| typecheck | `pnpm typecheck` | `tsc --noEmit` → exit 0 |
| unit | `pnpm test` | 4 files / 23 tests passed |
| build | `pnpm build` | compiled, 7 static pages |
| e2e | `PORT=3100 pnpm test:e2e` | **56 passed** (chromium + firefox) |
| docs | `check-context` / `check-docs` | ok — 54 documents, every relative link resolves |

`tests/unit/theme-tokens.test.ts` (novo) falha se: existir mais de um bloco
`[data-theme]`; `@theme static` e `[data-theme="matrix"]` divergirem em qualquer token de
cor; algum hex for azul-dominante; houver Playfair/Inter/Geist; ou sobrar literal de
paleta legada em `src/`.

### DOM audit — `dom-audit.json`

`node scripts/theme-qa.mjs http://localhost:3100 docs/evidence/run-task-0.4` (Playwright,
chromium, `reducedMotion`, 1× DPR) → **0 violations, 0 console errors**.

| Rota | Largura | Elementos | Fonte (body) | bg (body) | Violações | Erros console |
| --- | --- | --- | --- | --- | --- | --- |
| `/` | 390 | 133 | Manrope | `rgb(0, 0, 0)` | 0 | 0 |
| `/app` | 390 | 94 | Manrope | `rgb(0, 0, 0)` | 0 | 0 |
| `/` | 1440 | 133 | Manrope | `rgb(0, 0, 0)` | 0 | 0 |
| `/app` | 1440 | 94 | Manrope | `rgb(0, 0, 0)` | 0 | 0 |

Violação = cor computada azul-dominante (`b > g`) ou neutro fora de preto/alpha.

### Pixel audit — `pixel-audit.json`

`python3 scripts/theme-audit.py docs/evidence/run-task-0.4` → **0 pixels off-token**.

| Screenshot | Tamanho | Preto | Tokens exatos | Cores distintas | Violações |
| --- | --- | --- | --- | --- | --- |
| `app-1440.png` | 1440×900 | 73.55% | 92.34% | 949 | **0** |
| `app-390.png` | 390×1127 | 57.73% | 91.88% | 987 | **0** |
| `landing-1440.png` | 1440×1553 | 76.96% | 94.01% | 1121 | **0** |
| `landing-390.png` | 390×2370 | 59.12% | 92.96% | 1141 | **0** |

Violação = `b > g + 4` (azul), cinza neutro > 16, ou branco. Anti-alias entre cores da
rampa é permitido; ver `scripts/theme-audit.py`.

### Screenshots

- `screenshots/landing-390.png` (390×2370, full page)
- `screenshots/landing-1440.png` (1440×1553, full page)
- `screenshots/app-390.png` (390×1127, full page)
- `screenshots/app-1440.png` (1440×900)

## Reproduzir

```bash
source ~/.nvm/nvm.sh && nvm use
pnpm test && pnpm lint && pnpm typecheck && pnpm build
PORT=3100 pnpm start -p 3100 &
pnpm theme:qa -- http://localhost:3100 docs/evidence/run-task-0.4
pnpm theme:audit docs/evidence/run-task-0.4
```

> `.env.local` local (gitignored) precisa das 4 variáveis obrigatórias do `env.schema`.
