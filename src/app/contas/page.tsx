import type { Metadata } from "next";
import { Suspense } from "react";
import { AppNav } from "./_components/app-nav";
import { BillsByStatus } from "./_components/bills-by-status";
import { OutsideCashPanelView } from "./_components/outside-cash-panel";
import { ContasStatusFilters } from "./_components/status-filters";
import { requireContasOwner } from "./_lib/owner";
import { fetchContasBills } from "./_lib/queries";
import {
  buildContasView,
  buildOutsideCashPanel,
  parseContasFilters,
  type SearchParamsRecord,
  STATUS_META,
} from "./_lib/view";

export const metadata: Metadata = {
  title: "Contas",
  description:
    "Contas e dívidas por status e prioridade, com painel separado dos compromissos fora do caixa.",
};

type ContasPageProps = {
  searchParams: Promise<SearchParamsRecord>;
};

/**
 * `/contas` — bills grouped by status and priority order, with a separate
 * outside-cash panel (§3.8). The async gate (cookies + `searchParams` + RLS
 * read) sits behind Suspense because Next 16 `cacheComponents` requires it.
 */
export default function ContasPage({ searchParams }: ContasPageProps) {
  return (
    <div className="min-h-screen">
      <AppNav />
      <Suspense fallback={<ContasFallback />}>
        <ContasContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function ContasFallback() {
  return (
    <main
      className="container-grid py-10 lg:py-14"
      aria-busy="true"
      aria-label="Carregando contas"
    >
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-4 h-10 w-64 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-8 h-10 w-full animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-4 h-56 w-full animate-pulse rounded-lg bg-surface-raised" />
      <div className="mt-4 h-56 w-full animate-pulse rounded-lg bg-surface-raised" />
    </main>
  );
}

async function ContasContent({ searchParams }: ContasPageProps) {
  await requireContasOwner();

  const [bills, params] = await Promise.all([fetchContasBills(), searchParams]);
  const filter = parseContasFilters(params);
  const view = buildContasView(bills, filter);
  const outsideCash = buildOutsideCashPanel(bills);
  const statusHeading =
    filter.status === undefined
      ? "Todos os status"
      : `Status: ${STATUS_META[filter.status].label}`;

  return (
    <main className="container-grid py-10 lg:py-14">
      <p className="label-mono flex items-center gap-2">
        <span className="status-dot" aria-hidden="true" />
        contas · dívidas
      </p>
      <h1 className="mt-3 text-headline-lg">Contas e dívidas</h1>
      <p className="mt-2 max-w-2xl text-body-md text-text-secondary">
        {view.total} títulos agrupados por status e ordenados por prioridade (P1 primeiro)
        e vencimento. Bloqueados, calotes, condicional e recebível do Leandro ficam no
        painel fora do caixa e não entram no saldo.
      </p>

      <section className="mt-8" aria-labelledby="filtros-heading">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="label-mono">filtro por status</p>
            <h2 id="filtros-heading" className="mt-1 text-headline-sm">
              {statusHeading}
            </h2>
          </div>
          <p className="label-mono" aria-live="polite">
            {filter.status === undefined
              ? `${view.total} ${view.total === 1 ? "título" : "títulos"}`
              : `${view.visible} de ${view.total} ${view.total === 1 ? "título" : "títulos"}`}
          </p>
        </div>
        <ContasStatusFilters view={view} />
      </section>

      <BillsByStatus view={view} />

      <OutsideCashPanelView panel={outsideCash} />
    </main>
  );
}
