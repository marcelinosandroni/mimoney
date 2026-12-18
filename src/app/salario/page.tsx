import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { PayrollForm } from "./_components/payroll-form";
import { PayrollHistory } from "./_components/payroll-history";
import { PayrollLatest } from "./_components/payroll-latest";
import { currentCompetence } from "./_lib/money";
import { requireSalarioOwner } from "./_lib/owner";
import { listPayrollRuns } from "./_lib/queries";

export const metadata: Metadata = {
  title: "Salário",
  description:
    "Cálculo do salário líquido com INSS, IRRF, dependentes e descontos, com histórico de runs.",
};

type SalarioPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * `/salario` — payroll calculation + run history (plan §5 / TASK-5.2).
 * Server component: the async gate (owner, cookies, RLS reads) sits behind
 * Suspense because `cacheComponents` requires uncached data inside a boundary.
 * The math lives in `lib/domain/payroll.ts`; the Server Action persists each
 * run in `payroll_runs`.
 */
export default function SalarioPage({ searchParams }: SalarioPageProps) {
  return (
    <Suspense fallback={<SalarioFallback />}>
      <SalarioGate searchParams={searchParams} />
    </Suspense>
  );
}

function SalarioFallback() {
  return (
    <div className="min-h-screen">
      <AppHeader current="/salario" />
      <main
        className="container-grid py-12 lg:py-20"
        aria-busy="true"
        aria-label="Carregando salário"
      >
        <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
        <div className="mt-5 h-10 w-64 animate-pulse rounded-sm bg-surface-raised" />
        <div className="mt-10 grid gap-6 lg:grid-cols-5">
          <div className="h-80 animate-pulse rounded-lg bg-surface-raised lg:col-span-2" />
          <div className="h-80 animate-pulse rounded-lg bg-surface-raised lg:col-span-3" />
        </div>
      </main>
    </div>
  );
}

async function SalarioGate({ searchParams }: SalarioPageProps) {
  await requireSalarioOwner();
  const params = await searchParams;
  const saved = firstParam(params.ok) === "salvo";
  const runs = await listPayrollRuns();

  return (
    <div className="min-h-screen">
      <AppHeader current="/salario" />
      <main className="container-grid py-12 lg:py-20">
        <p className="kicker">
          <span className="status-dot" aria-hidden="true" />
          folha · {runs[0] ? "competência" : "primeiro cálculo"}
        </p>
        <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
          Salário líquido
        </h1>
        <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
          INSS progressivo, IRRF por dependentes e descontos fixos (vale, saúde, dental)
          calculados pela mesma camada de domínio do app e do MCP. Cada cálculo fica
          gravado em <span className="font-mono">payroll_runs</span>.
        </p>

        {saved ? (
          <p
            role="status"
            className="mt-6 rounded-lg border border-primary/40 bg-primary/10 px-4 py-3 text-body-sm text-primary"
          >
            Holerite calculado e salvo no histórico.
          </p>
        ) : null}

        <div className="mt-10 grid gap-6 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <PayrollForm defaultCompetence={currentCompetence()} />
          </div>
          <div className="lg:col-span-3">
            <PayrollLatest run={runs[0]} />
          </div>
        </div>

        <div className="mt-4">
          <PayrollHistory runs={runs} />
        </div>
      </main>
    </div>
  );
}
