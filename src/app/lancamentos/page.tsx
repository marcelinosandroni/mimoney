import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { formatCategoryLabel } from "@/lib/format/currency";
import { LancamentosFiltersForm } from "./_components/filters";
import { LancamentosPagination } from "./_components/pagination";
import { TransactionForm } from "./_components/transaction-form";
import { TransactionsTable } from "./_components/transactions-table";
import { deriveLancamentoBadges } from "./_lib/badges";
import { todayIsoDate } from "./_lib/format";
import { requireLancamentosOwner } from "./_lib/owner";
import {
  fetchLancamentoLedger,
  fetchLancamentos,
  getLancamento,
  type LancamentoRow,
  type LancamentoViewRow,
  listAccountOptions,
  listCategoryOptions,
} from "./_lib/queries";
import {
  buildLancamentosHref,
  FLASH_MESSAGES,
  type LancamentosFilters,
  parseLancamentosSearchParams,
  type SearchParamsRecord,
} from "./_lib/schema";

export const metadata: Metadata = {
  title: "Lançamentos",
  description:
    "Lista e edição dos lançamentos do ledger: filtre por período, conta, categoria e direção.",
};

type LancamentosPageProps = {
  searchParams: Promise<SearchParamsRecord>;
};

/**
 * `/lancamentos` — list + filters + CRUD.
 *
 * The async gate (cookies via owner check, `searchParams`, Supabase reads) sits
 * behind Suspense because Next 16 `cacheComponents` requires uncached data
 * inside a boundary. The header renders outside it so navigation is instant.
 */
export default function LancamentosPage({ searchParams }: LancamentosPageProps) {
  return (
    <div className="min-h-screen">
      <AppHeader current="/lancamentos" />
      <Suspense fallback={<LancamentosFallback />}>
        <LancamentosContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function LancamentosFallback() {
  return (
    <main
      className="container-grid py-12 lg:py-20"
      aria-busy="true"
      aria-label="Carregando lançamentos"
    >
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-5 h-10 w-64 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-10 h-48 w-full animate-pulse rounded-xl bg-surface-raised" />
      <div className="mt-6 h-64 w-full animate-pulse rounded-xl bg-surface-raised" />
    </main>
  );
}

async function LancamentosContent({ searchParams }: LancamentosPageProps) {
  await requireLancamentosOwner();

  const filters = parseLancamentosSearchParams(await searchParams);

  const [accounts, categories, list, ledger, editingRow] = await Promise.all([
    listAccountOptions(),
    listCategoryOptions(),
    fetchLancamentos(filters),
    fetchLancamentoLedger(),
    filters.editId ? getLancamento(filters.editId) : Promise.resolve(null),
  ]);

  const activeFilters: LancamentosFilters = { ...filters, page: list.page };

  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));
  const categoryOptions = categories.map((category) => ({
    ...category,
    // DB category names are slugs (ex.: `presente_natal_familia`).
    name: formatCategoryLabel(category.name),
  }));
  const categoryNames = new Map(
    categoryOptions.map((category) => [category.id, category.name]),
  );

  const viewRows: LancamentoViewRow[] = list.rows.map((row) => ({
    ...row,
    accountName: accountNames.get(row.accountId) ?? "Conta não encontrada",
    categoryName:
      row.categoryId === null
        ? null
        : (categoryNames.get(row.categoryId) ?? "Categoria não encontrada"),
  }));

  const badges = deriveLancamentoBadges(viewRows, ledger);

  const editing = editingRow && editingRow.transferId === null ? editingRow : null;
  const editMissing = filters.editId !== undefined && editingRow === null;
  const editTransferLeg = editingRow !== null && editingRow.transferId !== null;

  const hasFilters =
    filters.from !== undefined ||
    filters.to !== undefined ||
    filters.accountId !== undefined ||
    filters.categoryId !== undefined ||
    filters.direction !== undefined;

  const totalLabel = `${list.total} ${list.total === 1 ? "lançamento" : "lançamentos"}`;

  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="kicker">movimentações</p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        Lançamentos
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
        Entradas e saídas do dia a dia, ordenadas da data mais recente para a mais antiga.
        Estornos aparecem pareados à compra correspondente; transferências mostram as duas
        pernas e ficam fora dos totais realizados.
      </p>

      {filters.ok ? (
        <p
          role="status"
          className="mt-6 rounded-lg border border-primary/40 bg-primary/10 px-4 py-3 text-body-sm text-primary"
        >
          {FLASH_MESSAGES[filters.ok]}
        </p>
      ) : null}

      {editTransferLeg ? (
        <p
          role="alert"
          className="mt-6 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          Perna de transferência não pode ser editada individualmente. Exclua o lançamento
          no histórico para remover a transferência.
        </p>
      ) : null}

      {editMissing ? (
        <p
          role="alert"
          className="mt-6 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          Lançamento não encontrado para edição. Ele pode ter sido excluído ou o link está
          incompleto.
        </p>
      ) : null}

      <div className="mt-10 flex flex-col gap-6">
        <LancamentosFiltersForm
          filters={activeFilters}
          accounts={accounts}
          categories={categoryOptions}
        />

        <TransactionForm
          key={editing?.id ?? "create"}
          mode={editing ? "edit" : "create"}
          accounts={accounts}
          categories={categoryOptions}
          transaction={editing ? toEditableTransaction(editing) : undefined}
          defaultOccurredOn={todayIsoDate()}
          cancelHref={buildLancamentosHref(activeFilters, {
            editId: undefined,
            ok: undefined,
          })}
        />

        <section className="card" aria-labelledby="lista-heading">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="label-mono">lista</p>
              <h2 id="lista-heading" className="mt-2 text-headline-sm">
                {hasFilters ? "Lançamentos filtrados" : "Todos os lançamentos"}
              </h2>
            </div>
            <p className="label-mono" aria-live="polite">
              {totalLabel}
            </p>
          </div>

          {viewRows.length > 0 ? (
            <>
              <div className="mt-6">
                <TransactionsTable
                  rows={viewRows}
                  badges={badges}
                  filters={activeFilters}
                />
              </div>
              <LancamentosPagination
                filters={activeFilters}
                total={list.total}
                page={list.page}
                totalPages={list.totalPages}
                limit={list.limit}
              />
            </>
          ) : (
            <div className="mt-8 rounded-xl border border-dashed border-border-prominent px-6 py-12 text-center">
              <p className="text-body-md text-text-primary">
                Nenhum lançamento encontrado.
              </p>
              <p className="mt-1 text-body-sm text-text-secondary">
                {hasFilters
                  ? "Ajuste o período, a conta, a categoria ou a direção — ou limpe os filtros."
                  : "Crie o primeiro lançamento no formulário acima."}
              </p>
              {hasFilters ? (
                <a href="/lancamentos" className="btn-secondary tap-target mt-4">
                  Limpar filtros
                </a>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

function toEditableTransaction(row: LancamentoRow) {
  return {
    id: row.id,
    occurredOn: row.occurredOn,
    accountId: row.accountId,
    direction: row.direction,
    amountCents: row.amountCents,
    categoryId: row.categoryId,
    description: row.description,
    detail: row.detail,
    isRefund: row.isRefund,
  };
}
