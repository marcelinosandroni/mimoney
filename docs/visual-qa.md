# Visual-QA — tema Matrix, 390×844 e 1440×900 (TASK-7.1)

Varredura autenticada (magic link real Supabase via `/auth/callback`, mesma
sessão RLS do owner que `tests/e2e/dashboard.spec.ts`) em todas as telas, feita
por `scripts/visual-qa.mjs` contra o build de produção (`next start`).

## Resultado por tela

| Página | 390 | 1440 | achados | corrigidos |
|---|---|---|---|---|
| `/` (dashboard) | ok · sem overflow · 0 cor fora dos tokens · contraste ok · alvos ≥44px | ok · idem | 2 (header sem `/config` e demais rotas; overflow ~7px do header em 390px) | 2 |
| `/lancamentos` | ok · sem overflow · 0 cor fora dos tokens · contraste ok · alvos ≥44px | ok · idem | 2 (nav local duplicado; contraste AA de `label-mono`/`×` do terminal em `text-muted`) | 2 |
| `/previsao` | ok · sem overflow · 0 cor fora dos tokens · contraste ok · alvos ≥44px | ok · idem | 1 (contraste AA de zeros/eyebrows em `text-muted`) | 1 |
| `/salario` | ok · sem overflow · 0 cor fora dos tokens · contraste ok · alvos ≥44px | ok · idem | 1 (contraste AA de metadados/histórico em `text-muted`) | 1 |
| `/contas` | ok · sem overflow · 0 cor fora dos tokens · contraste ok · alvos ≥44px | ok · idem | 3 (overflow 413px em 390px; nav local duplicado; contraste AA de `text-muted`/`label-mono`/`×`) | 3 |
| `/importar` | ok · sem overflow · 0 cor fora dos tokens · contraste ok · alvos ≥44px | ok · idem | 2 (nav local duplicado; contraste AA de `text-muted`/`label-mono`) | 2 |
| `/config` | ok · sem overflow · 0 cor fora dos tokens · contraste ok · alvos ≥44px | ok · idem | 5 (overflow 519px em 390px no grid do MCP docs; selects 41px < 44px; `summary` "exemplo curl" 16px; contraste AA de `text-muted`; `×` do terminal) | 5 |

**Achados corrigidos: 16 · pendentes: 0**

## Correções aplicadas

1. **Header único com todas as rotas** — `src/components/app-header.tsx` passou a
   listar Dashboard, Lançamentos, Previsão, Salário, Contas, Importar, Config e
   Sair, com `aria-current="page"` via prop `current`. Os três headers locais
   duplicados (`lancamentos`, `importar`, `contas` → `_components/app-nav.tsx`)
   foram removidos e essas telas usam `AppHeader`.
2. **Overflow do header em 390px (~7px, TASK-5.1)** — a nav agora vive num
   scroller horizontal (`flex min-w-0 flex-1 overflow-x-auto`, inner `w-max
   ml-auto`) com a máscara `.nav-scroller` (fade nas bordas, scrollbar oculta);
   marca e botão Sair ficam `shrink-0`. Nenhum item empurra o documento.
3. **Overflow de `/contas` em 390px** — o `<p>` "soma fora do caixa …" tinha
   `whitespace-nowrap` (368px em card de ~302px). Removido o nowrap; o texto
   quebra em linha.
4. **Overflow de `/config` em 390px** — os dois filhos do grid de exemplos
   `tools/list` / `tools/call` em `mcp-docs.tsx` ganharam `min-w-0`; o `<pre>`
   já tem `overflow-x-auto` e agora rola dentro do card em vez de esticar o
   documento (a tabela de tokens também já vive em wrapper `overflow-x-auto`).
5. **Alvos < 44px** — `.field` ganhou `min-height: 2.75rem` (inputs/selects de
   `/config` tinham 41px); o `<summary>` "exemplo curl" recebeu `tap-target`.
6. **Contraste AA** — `--color-text-muted` (#1f8040) dá 4.07:1 sobre
   `#030705` e 4.22:1 sobre `#000`, abaixo de 4.5:1 para texto pequeno. Os
   tokens do tema não foram alterados (paleta canônica do portfólio, travada em
   `tests/unit/theme-tokens.test.ts`); `.label-mono`, os usos de
   `text-text-muted` no app e os botões `×` do terminal passaram a usar
   `--color-text-secondary` (#2fbf60, ~8.5:1). Placeholders seguem `text-muted`
   (decorativos).

## Checklist programático (0 violações em 14/14 capturas)

- `document.scrollWidth <= window.innerWidth` — sem overflow horizontal.
- Varredura de `getComputedStyle` em `color`, `background*`, `border*`,
  `outlineColor`, `fill`, `stroke`: nenhum `rgb` com canal azul dominante
  (`b > r+40 && b > g+40`, nem `b > g+4`) e nenhum cinza fora da rampa.
- Contraste WCAG AA (4.5:1 texto normal, 3:1 texto grande) por folha de texto
  visível, com background efetivo composto.
- Alvos interativos (`a`, `button`, `summary`, `input`, `select`, `textarea`)
  ≥ 44px em 390px (e também em 1440px).
- Zero erros de console / respostas ≥400.
- Auditoria de pixels dos 14 PNGs: 0 pixels azul-dominante (`b > r+40 && b > g+40`)
  e 0 pixels com `b > g+4`.

## Evidências

- Prints: `/home/ec2-user/.hermes/shared/prints/mimoney-<rota>-<390|1440>.png`
  (14 arquivos; `/` usa o nome `dashboard`; full-page).
- Relatório bruto: `docs/evidence/visual-qa/report.json` (métricas por rota ×
  viewport, contagens de cor/contraste/alvos e erros de console).
- Reprodução: `pnpm build && npx next start -p 3100 &` e
  `node scripts/visual-qa.mjs http://localhost:3100`.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` — exit 0.

## Rodada de restyle Matrix (comparação com o portfólio)

Comparação feita entre prints do app (`mimoney-*`), o portfólio real
(`marcelinosandroni.com` com `msd:theme:v1=matrix`; prints
`portfolio-home-1440.png`, `portfolio-resume-1440.png`, `portfolio-home-390.png`)
e `SDD/DESIGN.md`.

Divergências encontradas e corrigidas:

1. **Wordmark divergente** — app usava `>_ MiMoney` em mono; portfólio usa marca
   sans extrabold com ponto neon (`MSD.`). Virou `MiMoney.` extrabold com ponto
   em `text-primary` no app header, site header e footer.
2. **Sem estado ativo na navegação** — 8 links mono planos sem indicador. Agora
   a rota ativa tem texto `text-text-primary` e underline neon; nav em mono
   uppercase `0.08em`, rolável em 390px.
3. **Header sem ritmo de portfólio** — altura/padding/border alinhados ao header
   sticky do portfólio (`1px border-border-subtle`, container 1240px, 68px).
4. **Hero sem hierarquia de display** — `label-mono` + `h1 text-headline-lg`
   virou `kicker` com status dot + `display-hero-mobile`/`display-hero-lg`
   extrabold + subtítulo `text-body-lg text-text-secondary`, em todas as telas
   (dashboard, lançamentos, previsão, salário, contas, importar, config, login e
   landing).
5. **Ritmo vertical curto** — páginas em `py-10 lg:py-14` e grids em `mt-4/8
   gap-4` passaram a `py-12 lg:py-20`, blocos `mt-10 gap-6` (grade 8pt do SDD).
6. **Cards sem padrão único** — `.card` unificado: `bg-surface-raised`,
   `border border-border-subtle`, `rounded-xl`, `p-5 lg:p-6`; títulos de seção
   `label-mono` + `h2 text-headline-sm mt-2`; notas `mt-5 text-body-sm`.
7. **Valores monetários em mono** — números usavam `font-mono`; agora usam
   Manrope `font-semibold tabular-nums` (mono fica restrito a labels, datas de
   tabela e colunas técnicas), igual ao portfólio.
8. **Tabelas sem linguagem comum** — `transactions-table`, `forecast-table`,
   `payroll-history`, `tokens-panel` e `batch-history` usam `.data-table`
   (thead mono uppercase, linhas `border-border-subtle`, sem zebra), wrappers
   `overflow-x-auto` e `min-w-[…]` no mobile.
9. **Bordas/cantos inconsistentes** — `rounded-sm` em avisos, chips e skeletons
   virou `rounded-lg`/`rounded-xl`; `rounded-md` de cartões internos virou
   `rounded-xl`; badges `rounded` com `px-2.5 py-1` e tracking `0.08em`.
10. **Botões fora dos tokens de portfólio** — primário `rounded-lg`, semibold,
    glow neon discreto (`shadow 0 10px 30px -12px rgba(57,255,122,.45)`);
    secundário `surface-overlay` + border, `hover:border-text-secondary`;
    `active:scale-[0.98]`.
11. **Gráficos reescritos** — série diária em barras CSS com entradas
    `text-primary` e saídas `text-error`; categorias com trilha
    `surface-container-high` e share clampado 2–100%; waterfall com barras
    `rounded`, trilha `surface-container-high` e valores semânticos.
12. **Lista de contas e cartões** — linhas `py-4` com descrição `text-body-md
    font-medium`, metadados em `label-mono`, valores tabulares; cartões VA/POD
    em linhas com badge outline e total separado por `border-border-prominent`.
13. **Empty states e erros** — kicker "nada aqui" no lugar de "Empty";
    caixas de erro/aviso com `rounded-lg px-4 py-3 mt-5`; estado vazio com
    `rounded-xl border-dashed px-6 py-12`.
14. **Fundo/azul/branco** — nenhum azul, cinza neutro ou branco fora dos tokens
    Matrix; auditoria programática confirmou 0 ocorrências nas 14 capturas.

Após o restyle: `pnpm lint`, `pnpm typecheck`, `pnpm test` (422 passed, 3
skipped), `pnpm build` e `node scripts/visual-qa.mjs` — todos exit 0; 14/14
capturas com 0 achados duros.
