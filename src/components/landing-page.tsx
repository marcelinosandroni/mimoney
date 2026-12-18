import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";

/**
 * Public landing, shown at `/` only to visitors without an owner session.
 * The signed-in owner gets the dashboard on the same URL.
 */
export function LandingPage() {
  return (
    <>
      <a
        href="#main"
        className="tap-target sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-100 focus:rounded-md focus:bg-primary focus:px-4 focus:text-body-sm focus:font-semibold focus:text-on-primary"
      >
        Pular para o conteúdo
      </a>
      <SiteHeader />
      <main id="main">
        <section id="produto" className="border-b border-border-subtle">
          <div className="container-grid py-16 lg:py-24">
            <p className="status-pill">
              <span className="status-dot" aria-hidden="true" />
              controle financeiro pessoal
            </p>

            <h1 className="mt-6 text-display-hero-mobile font-extrabold tracking-tight text-balance lg:text-display-hero">
              Seu dinheiro em números que fecham.
            </h1>

            <p className="mt-6 max-w-2xl text-body-lg text-text-secondary">
              MiMoney substitui as planilhas: contas e carteiras, lançamentos com estorno
              pareado, transferências internas neutras, realizado por período e previsão
              até o fim do mês — em um só ledger, com toda a capacidade exposta via MCP.
            </p>

            <div className="mt-12 flex flex-wrap gap-3">
              <a href="/login" className="btn-primary tap-target">
                Abrir o app
              </a>
              <a href="#capacidades" className="btn-secondary tap-target">
                Ver capacidades
              </a>
            </div>
          </div>
        </section>

        <section id="capacidades" className="border-b border-border-subtle">
          <div className="container-grid py-16 lg:py-24">
            <p className="kicker">capacidades</p>
            <h2 className="mt-3 text-headline-lg">O que o MiMoney faz</h2>

            <div className="mt-10 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {CAPABILITIES.map((item) => (
                <article key={item.title} className="card">
                  <p className="label-mono">{item.tag}</p>
                  <h3 className="mt-3 text-headline-sm">{item.title}</h3>
                  <p className="mt-2 text-body-md text-text-secondary">
                    {item.description}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="stack">
          <div className="container-grid py-16 lg:py-24">
            <p className="kicker">stack</p>
            <h2 className="mt-3 text-headline-lg">Tecnologia em produção</h2>
            <div className="mt-8 flex flex-wrap gap-2.5">
              {STACK.map((tech) => (
                <span key={tech} className="chip px-3 py-1.5">
                  {tech}
                </span>
              ))}
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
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
