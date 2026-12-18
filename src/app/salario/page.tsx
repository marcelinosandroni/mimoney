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
        className="container-grid py-10 lg:py-14"
        aria-busy="true"
        aria-label="Carregando salário"
      >
        <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
        <div className="mt-4 h-10 w-64 animate-pulse rounded-sm bg-surface-raised" />
        <div className="mt-8 grid gap-4 lg:grid-cols-5">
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
      <main className="container-grid py-10 lg:py-14">
        <p className="label-mono flex items-center gap-2">
          <span className="status-dot" />
          folha · {runs[0] ? "competência" : "primeiro cálculo"}
        </p>
        <h1 className="mt-3 text-headline-lg">Salário líquido</h1>
        <p className="mt-2 max-w-2xl text-body-md text-text-secondary">
          INSS progressivo, IRRF por dependentes e descontos fixos (vale, saúde, dental)
          calculados pela mesma camada de domínio do app e do MCP. Cada cálculo fica
          gravado em <span className="font-mono">payroll_runs</span>.
        </p>

        {saved ? (
          <p
            role="status"
            className="mt-4 rounded-sm border border-primary/40 bg-primary/10 px-3 py-2 text-body-sm text-primary"
          >
            Holerite calculado e salvo no histórico.
          </p>
        ) : null}

        <div className="mt-8 grid gap-4 lg:grid-cols-5">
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
