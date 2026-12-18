import type { AccountOption, CategoryOption } from "../_lib/queries";
import {
  DEFAULT_LIST_LIMIT,
  type LancamentosFilters,
  LIST_LIMIT_OPTIONS,
} from "../_lib/schema";

interface LancamentosFiltersProps {
  filters: LancamentosFilters;
  accounts: AccountOption[];
  categories: CategoryOption[];
}

/**
 * GET form: the filters live in the URL (`searchParams`), so a filtered list
 * is shareable, bookmarkable and survives a refresh with zero client JS.
 */
export function LancamentosFiltersForm({
  filters,
  accounts,
  categories,
}: LancamentosFiltersProps) {
  return (
    <section className="card" aria-labelledby="filtros-heading">
      <p className="label-mono">filtros</p>
      <h2 id="filtros-heading" className="mt-2 text-headline-sm">
        Filtrar lançamentos
      </h2>

      <form
        method="get"
        action="/lancamentos"
        className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <div>
          <label htmlFor="filter-from" className="field-label">
            De
          </label>
          <input
            id="filter-from"
            name="from"
            type="date"
            defaultValue={filters.from ?? ""}
            className="field"
          />
        </div>

        <div>
          <label htmlFor="filter-to" className="field-label">
            Até
          </label>
          <input
            id="filter-to"
            name="to"
            type="date"
            defaultValue={filters.to ?? ""}
            className="field"
          />
        </div>

        <div>
          <label htmlFor="filter-account" className="field-label">
            Conta
          </label>
          <select
            id="filter-account"
            name="accountId"
            defaultValue={filters.accountId ?? ""}
            className="field"
          >
            <option value="">Todas as contas</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
                {account.isActive ? "" : " (inativa)"}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="filter-category" className="field-label">
            Categoria
          </label>
          <select
            id="filter-category"
            name="categoryId"
            defaultValue={filters.categoryId ?? ""}
            className="field"
          >
            <option value="">Todas as categorias</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="filter-direction" className="field-label">
            Direção
          </label>
          <select
            id="filter-direction"
            name="direction"
            defaultValue={filters.direction ?? ""}
            className="field"
          >
            <option value="">Todas as direções</option>
            <option value="in">Entradas</option>
            <option value="out">Saídas</option>
          </select>
        </div>

        <div>
          <label htmlFor="filter-limit" className="field-label">
            Por página
          </label>
          <select
            id="filter-limit"
            name="limit"
            defaultValue={String(filters.limit)}
            className="field"
          >
            {LIST_LIMIT_OPTIONS.map((limit) => (
              <option key={limit} value={limit}>
                {limit} lançamentos
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1 sm:col-span-2 lg:col-span-3">
          <button type="submit" className="btn-primary tap-target">
            Filtrar
          </button>
          <a
            href="/lancamentos"
            className="btn-secondary tap-target"
            aria-label={
              filters.limit === DEFAULT_LIST_LIMIT
                ? "Limpar filtros"
                : "Limpar filtros e voltar a 25 por página"
            }
          >
            Limpar
          </a>
        </div>
      </form>
    </section>
  );
}
