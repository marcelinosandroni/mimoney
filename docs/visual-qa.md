# Visual-QA — tema carbon, 390×844 e 1440×900

Varredura autenticada (magic link real Supabase via `/auth/callback`, mesma
sessão RLS do owner que `tests/e2e/dashboard.spec.ts`) em todas as telas, feita
por `scripts/visual-qa.mjs` contra o build de produção (`next start`).

## Rodada de migração Matrix → carbon

O tema Matrix (verde neon `#39ff7a` / preto `#000000`) foi substituído pelo
**carbon**, o default do kit (`~/sdd-ai-stack/themes/carbon/tokens.css`) e do
portfólio (`~/marcelinosandroni.github.io/src/app/globals.css` →
`[data-theme="carbon"]`). Nada do Matrix restou no código nem nos prints.

| O que | Onde | Estado |
|---|---|---|
| Tokens carbon (verbatim do kit: `#0a0d12` base, `#11151c` raised, `#f4f1ea` texto, `#94a3b8` secundário, `#7d8ba0` muted, `#baf336` lime, `#45dfa4` mint, `#93c5fd` slate blue, `#1e2633`/`#2d384b` bordas, fontes Manrope + JetBrains Mono + Playfair Display) | `src/app/theme.css` | ok |
| `<html data-theme="carbon">`, `viewport.themeColor = "#0a0d12"`, Playfair carregada | `src/app/layout.tsx` | ok |
| `THEME_IDS = ["carbon"]`, `DEFAULT_THEME = "carbon"` | `src/shared/lib/theme.ts` | ok |
| Glows/`rgba` do lime, glifo do date picker (`%2394a3b8`), comentários | `src/app/globals.css`, `src/shared/ui/terminal/matrix-terminal.css`, `src/shared/ui/signature/matrix-rain.css`, `src/shared/ui/button.tsx` | ok |
| Ícone/manifest/OG/core tokens | `src/app/icon.svg`, `public/*.png` (regenerados do SVG), `src/app/manifest.ts`, `src/app/opengraph-image.tsx` | ok |
| Docs e testes | `SDD/DESIGN.md §2/§7`, `SDD/APP.md`, `SDD/APP-STACK.md`, `SDD/ARCHITECTURE.md`, `README.md`, `tests/unit/theme-tokens.test.ts`, `src/shared/lib/theme.test.ts`, `tests/e2e/routes.spec.ts`, `tests/e2e/dashboard.spec.ts` | ok |

`tests/unit/theme-tokens.test.ts` agora: fixa os valores do master carbon,
compara `[data-theme="carbon"]` com `@theme static` token a token, exige as
três famílias, e **falha se qualquer hex matrix/phosphor** (19 literais) voltar
a `src/`, ou se um hex carbon aparecer fora de `theme.css` / `manifest.ts` /
`opengraph-image.tsx` / `icon.svg` / `layout.tsx` / `globals.css`.

### Resultado por tela (carbon)

| Página | 390 | 1440 | achados |
|---|---|---|---|
| `/` (dashboard) | ok · sem overflow · 0 cor fora da rampa · contraste ok · alvos ≥44px | ok · idem | 0 |
| `/lancamentos` | ok · idem | ok · idem | 0 |
| `/previsao` | ok · idem | ok · idem | 0 |
| `/salario` | ok · idem | ok · idem | 0 |
| `/contas` | ok · idem | ok · idem | 0 |
| `/importar` | ok · idem | ok · idem | 0 |
| `/config` | ok · idem | ok · idem | 0 |

**14/14 capturas · achados duros: 0 · pendentes: 0.**

### Checklist programático (0 violações em 14/14 capturas)

- `document.scrollWidth <= window.innerWidth` — sem overflow horizontal.
- Varredura de `getComputedStyle` em `color`, `background*`, `border*`,
  `outlineColor`, `fill`, `stroke`: **nenhum rgb da paleta Matrix/phosphor**
  (comparação exata contra os 19 hexes antigos) e **nenhum sinal neon-green**
  (`g - r >= 80 && g - b >= 62 && g >= 100`). O lime carbon (`#baf336`,
  `g-r=57`) e o mint (`#45dfa4`, `g-b=59`) ficam abaixo dos dois limiares por
  construção — então um acerto é resíduo do tema antigo, não falso positivo.
  `neutralAdvisories` fica em 0 e é só aviso.
- Contraste WCAG AA (4.5:1 texto normal, 3:1 texto grande) por folha de texto
  visível, com background efetivo composto — `0` achados (o muted `#7d8ba0`
  dá 5.5:1 sobre `#0a0d12`).
- Alvos interativos (`a`, `button`, `summary`, `input`, `select`, `textarea`)
  ≥ 44px em 390px e 1440px.
- Zero erros de console / respostas ≥400.
- Auditoria de pixels dos 14 PNGs dentro do próprio `scripts/visual-qa.mjs`
  (`pixelAudit`, decodifica o PNG em Node sem dependência externa):
  `white=0` (`min >= 240`), `black=0` (`(0,0,0)` puro — o chão do Matrix) e
  `neon=0` (o predicado neon-green acima, que pega `#39ff7a`, `#2fbf60`,
  `#1f8040`…). Em todas as 14 capturas: `px(white=0,black=0,neon=0)`.
- Cheque visual dos prints (visão): fundo slate `#0a0d12`/`#11151c`, texto
  warm off-white `#f4f1ea`, secundário `#94a3b8`, lime `#baf336` só em
  destaque/CTA/gráfico, erro rosado `#ffb4ab`; **nenhum verde neon** e nenhum
  preto puro.

## Evidências (carbon)

- Prints: `/home/ec2-user/.hermes/shared/prints/mimoney-<rota>-<390|1440>.png`
  (14 arquivos; `/` usa o nome `dashboard`; full-page) e cópia versionada em
  `docs/screenshots/visual-qa/mimoney-<rota>-<390|1440>.png`.
- Relatório bruto: `docs/evidence/visual-qa/report.json` (métricas por rota ×
  viewport, contagens de cor/contraste/alvos, `pixelAudit` e erros de console).
- Reprodução: `pnpm build && npx next start -p 3100 &`,
  `node scripts/visual-qa.mjs http://localhost:3100` e, por fim,
  `npx biome check --write docs/evidence/visual-qa/report.json`.
- Sonda de tema em `/login`: `data-theme="carbon"`, `body` fundo
  `rgb(10,13,18)`, cor `rgb(244,241,234)`, `meta[name=theme-color]` `#0a0d12`,
  Manrope + JetBrains Mono carregadas, `h1` peso 800 32px.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` — exit 0;
  `node scripts/visual-qa.mjs http://localhost:3100` — exit 0,
  `Total hard findings: 0`.

---

## Histórico — rodadas anteriores (tema Matrix, TASK-7.1 e restyle)

> As seções abaixo registram as rodadas de QA feitas quando o app ainda usava a
> paleta Matrix. Os números de cor (`#39ff7a`, `#2fbf60`, `#1f8040`,
> `#000000`) são **históricos** e não descrevem mais o app após a migração para
> carbon. Os prints das rodadas antigas foram substituídos pelos 14 atuais.

### Resultado por tela (TASK-7.1, Matrix)

| Página | 390 | 1440 | achados | corrigidos |
|---|---|---|---|---|
| `/` (dashboard) | ok | ok | 2 (header sem `/config` e demais rotas; overflow ~7px do header em 390px) | 2 |
| `/lancamentos` | ok | ok | 2 (nav local duplicado; contraste AA de `label-mono`/`×` em `text-muted`) | 2 |
| `/previsao` | ok | ok | 1 (contraste AA de zeros/eyebrows em `text-muted`) | 1 |
| `/salario` | ok | ok | 1 (contraste AA de metadados/histórico em `text-muted`) | 1 |
| `/contas` | ok | ok | 3 (overflow 413px em 390px; nav local duplicado; contraste AA) | 3 |
| `/importar` | ok | ok | 2 (nav local duplicado; contraste AA) | 2 |
| `/config` | ok | ok | 5 (overflow 519px no grid do MCP docs; selects 41px; `summary` 16px; contraste AA; `×` do terminal) | 5 |

**Achados corrigidos: 16 · pendentes: 0**

### Correções aplicadas (TASK-7.1 / restyle)

1. **Header único com todas as rotas** — `src/components/app-header.tsx` lista
   Dashboard, Lançamentos, Previsão, Salário, Contas, Importar, Config e Sair,
   com `aria-current="page"` via prop `current`. Headers locais duplicados
   removidos.
2. **Overflow do header em 390px** — nav em scroller horizontal
   (`flex min-w-0 flex-1 overflow-x-auto`, inner `w-max ml-auto`) com máscara
   `.nav-scroller`; marca e botão Sair `shrink-0`.
3. **Overflow de `/contas` em 390px** — removido `whitespace-nowrap` do `<p>`
   "soma fora do caixa".
4. **Overflow de `/config` em 390px** — filhos do grid de exemplos
   `tools/list`/`tools/call` ganharam `min-w-0`.
5. **Alvos < 44px** — `.field` com `min-height: 2.75rem`; `<summary>` com
   `tap-target`.
6. **Contraste AA** — usos de `text-muted` em texto pequeno passaram a
   `text-secondary`; placeholders seguem `text-muted`.
7. **Wordmark** — `MiMoney.` em Manrope extrabold com ponto em `text-primary`.
8. **Nav com estado ativo** — rota ativa em `text-text-primary` + underline.
9. **Header com ritmo de portfólio** — sticky, `1px border-border-subtle`,
   container 1240px, 68px.
10. **Hero com hierarquia de display** — kicker com status dot +
    `display-hero-mobile`/`display-hero-lg` + subtítulo `text-body-lg
    text-text-secondary`.
11. **Ritmo vertical** — `py-12 lg:py-20`, blocos `mt-10 gap-6` (grade 8pt).
12. **Cards unificados** — `.card` com `bg-surface-raised`,
    `border-border-subtle`, `rounded-xl`, `p-5 lg:p-6`.
13. **Valores monetários** — Manrope `font-semibold tabular-nums` (mono só em
    labels/datas/colunas técnicas).
14. **Tabelas** — `.data-table` com wrapper `overflow-x-auto`.
15. **Botões** — primário `rounded-lg`, semibold, glow discreto do accent;
    secundário `surface-overlay` + border; `active:scale-[0.98]`.
16. **Gráficos** — barras CSS em `text-primary` (entradas) e `text-error`
    (saídas).
17. **Calendário nativo** — o glifo UA branco foi trocado por SVG inline com a
    cor de `--color-text-secondary` (hoje `%2394a3b8`) no `globals.css`.

### Passe final de pixels (TASK-7.1, Matrix)

O sweep de DOM não vê glifos pintados pela UA: sobraram 3 ícones nativos de
calendário brancos nos campos `input[type="date"]`/`[type="month"]`.
`color-scheme: dark` não recolore o `::-webkit-calendar-picker-indicator` no
Chromium; o pseudo-elemento passou a receber um SVG calendário inline. Para não
repetir o furo, `scripts/visual-qa.mjs` roda `pixelAudit` em cada PNG e soma os
pixels fora da rampa aos achados duros (exit 1 se houver qualquer um).
