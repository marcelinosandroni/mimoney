import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { formatIsoDate } from "@/lib/format/currency";
import { BillsByStatus } from "./_components/bills-by-status";
import { OutsideCashPanelView } from "./_components/outside-cash-panel";
import { ContasStatusFilters } from "./_components/status-filters";
import { requireContasOwner } from "./_lib/owner";
import { paidStatusForKind, parsePayFlash, payVerb, todayIsoDate } from "./_lib/pay";
import { fetchContasBills, listPayAccounts, listPayCategories } from "./_lib/queries";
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
      <AppHeader current="/contas" />
      <Suspense fallback={<ContasFallback />}>
        <ContasContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function ContasFallback() {
  return (
    <main
      className="container-grid py-12 lg:py-20"
      aria-busy="true"
      aria-label="Carregando contas"
    >
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-5 h-10 w-64 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-8 h-10 w-full animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-4 h-56 w-full animate-pulse rounded-xl bg-surface-raised" />
      <div className="mt-4 h-56 w-full animate-pulse rounded-xl bg-surface-raised" />
    </main>
  );
}

async function ContasContent({ searchParams }: ContasPageProps) {
  await requireContasOwner();

  const [bills, params, accounts, categories] = await Promise.all([
    fetchContasBills(),
    searchParams,
    listPayAccounts(),
    listPayCategories(),
  ]);
  const filter = parseContasFilters(params);
  const view = buildContasView(bills, filter);
  const outsideCash = buildOutsideCashPanel(bills);
  const flash = parsePayFlash(params);
  const flashBill = flash
    ? bills.find((bill) => bill.id === flash.paidBillId)
    : undefined;
  const nextBill =
    flash?.nextBillId !== undefined
      ? bills.find((bill) => bill.id === flash.nextBillId)
      : undefined;
  const statusHeading =
    filter.status === undefined
      ? "Todos os status"
      : `Status: ${STATUS_META[filter.status].label}`;

  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="kicker">
        <span className="status-dot" aria-hidden="true" />
        contas · dívidas
      </p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        Contas e dívidas
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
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

      <BillsByStatus
        view={view}
        payOptions={{ accounts, categories, today: todayIsoDate() }}
      />

      {flash ? (
        <div
          role="status"
          data-pay-flash={flash.paidBillId}
          className="card mt-4 border-primary/50"
        >
          <p className="kicker">
            <span className="status-dot" aria-hidden="true" />
            pagamento registrado
          </p>
          <p className="mt-2 text-body-sm text-text-primary">
            {flashBill
              ? `${payVerb(flashBill.kind)} registrado: ${flashBill.description} agora está ${paidStatusForKind(flashBill.kind)}.`
              : `Conta ${flash.paidBillId} marcada como paga/recebida.`}{" "}
            Transação criada e vinculada (sem duplicar em reenvio).
          </p>
          {flash.nextBillId ? (
            <p
              className="mt-1 text-body-sm text-text-secondary"
              data-pay-next={flash.nextBillId}
            >
              Próximo vencimento criado:{" "}
              <span className="font-mono text-text-primary">{flash.nextBillId}</span>
              {(flash.nextDueOn ?? nextBill?.dueOn)
                ? ` — vence ${formatIsoDate((flash.nextDueOn ?? nextBill?.dueOn) as string)}.`
                : "."}
            </p>
          ) : null}
        </div>
      ) : null}

      <OutsideCashPanelView panel={outsideCash} />
    </main>
  );
}
