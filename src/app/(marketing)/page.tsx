/**
 * The public landing page.
 *
 * The first thing a visitor sees. Every class is a token from
 * `src/app/theme.css` (via `globals.css`) — Matrix green on black, Manrope for
 * prose and JetBrains Mono for instrumentation. Product numbers only appear
 * once the domain reads them from the ledger (Phase 2); this shell makes no
 * numeric claims.
 */
export default function HomePage() {
  return (
    <>
      <section id="produto" className="border-b border-border-subtle">
        <div className="container-grid py-16 lg:py-24">
          <p className="label-mono inline-flex items-center gap-2">
            <span className="status-dot" />
            controle financeiro pessoal
          </p>

          <h1 className="mt-4 text-display-hero-mobile font-extrabold tracking-tight text-balance lg:text-display-hero">
            Seu dinheiro em números que fecham.
          </h1>

          <p className="mt-6 max-w-2xl text-body-lg text-text-secondary">
            MiMoney substitui as planilhas: contas e carteiras, lançamentos com estorno
            pareado, transferências internas neutras, realizado por período e previsão até
            o fim do mês — em um só ledger, com toda a capacidade exposta via MCP.
          </p>

          <div className="mt-10 flex flex-wrap gap-3">
            <a href="/app" className="btn-primary">
              Abrir o app
            </a>
            <a href="#capacidades" className="btn-secondary">
              Ver capacidades
            </a>
          </div>
        </div>
      </section>

      <section id="capacidades" className="container-grid py-16 lg:py-20">
        <p className="label-mono">Capacidades</p>
        <h2 className="mt-3 text-headline-md">O que o MiMoney faz</h2>

        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {CAPABILITIES.map((item) => (
            <article key={item.title} className="card">
              <p className="label-mono">{item.tag}</p>
              <h3 className="mt-2 text-headline-sm">{item.title}</h3>
              <p className="mt-2 text-body-sm text-text-secondary">{item.description}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="stack" className="border-t border-border-subtle">
        <div className="container-grid py-16 lg:py-20">
          <p className="label-mono">Stack</p>
          <h2 className="mt-3 text-headline-md">Tecnologia em produção</h2>
          <div className="mt-6 flex flex-wrap gap-2">
            {STACK.map((tech) => (
              <span key={tech} className="chip">
                {tech}
              </span>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}

const CAPABILITIES = [
  {
    tag: "ledger",
    title: "Ledger único",
    description:
      "Lançamentos com estorno pareado (só o líquido conta) e transferências internas neutras no realizado.",
  },
  {
    tag: "realizado",
    title: "Realizado por período",
    description:
      "Entrou, saiu e sobrou calculados pela mesma camada de domínio que o app e o MCP usam.",
  },
  {
    tag: "previsão",
    title: "Previsão até 31/12",
    description:
      "Saldo acumulado dia a dia, com contas a pagar e os cartões VA e POD em linha própria.",
  },
  {
    tag: "contas",
    title: "Contas e dívidas",
    description:
      "Contas por status e prioridade; pagar uma conta gera a transação vinculada.",
  },
  {
    tag: "import",
    title: "Importação Caixa e Alelo",
    description:
      "CSVs reais com dedupe por hash — reimportar nunca duplica um lançamento.",
  },
  {
    tag: "mcp",
    title: "Servidor MCP",
    description: "Leitura e escrita via tools MCP com escopo, idempotência e auditoria.",
  },
] as const;

const STACK = [
  "Next.js 16",
  "React 19",
  "TypeScript",
  "Tailwind v4",
  "Supabase",
  "PostgreSQL",
  "Zod",
  "Vitest",
  "Playwright",
] as const;
