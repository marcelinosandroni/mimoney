import type { ConfigCategory } from "../_lib/queries";
import { toggleCategoryFormAction } from "../actions";

function directionLabel(direction: ConfigCategory["direction"]): string {
  return direction === "in" ? "Entrada" : "Saída";
}

/**
 * `/config` — categories section. Lists every category and toggles
 * `is_active` (never deletes, so old transactions keep their category).
 */
export function CategoriesPanel({
  categories,
  error,
}: {
  categories: ConfigCategory[];
  error: boolean;
}) {
  const activeCount = categories.filter((category) => category.isActive).length;

  return (
    <section
      id="categorias"
      className="card scroll-mt-20"
      aria-labelledby="categorias-heading"
    >
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="label-mono">taxonomia</p>
          <h2 id="categorias-heading" className="mt-2 text-headline-sm">
            Categorias
          </h2>
        </div>
        <p className="label-mono">
          {activeCount} ativas · {categories.length} no total
        </p>
      </div>
      <p className="mt-3 max-w-2xl text-body-md text-text-secondary">
        Desativar remove a categoria das listas de escolha sem apagar o histórico — os
        lançamentos antigos continuam vinculados a ela.
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-5 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          Não foi possível carregar as categorias. Recarregue a página.
        </p>
      ) : null}

      {!error && categories.length === 0 ? (
        <p className="mt-8 rounded-xl border border-dashed border-border-prominent px-6 py-10 text-center text-body-sm text-text-secondary">
          Nenhuma categoria cadastrada.
        </p>
      ) : null}

      {categories.length > 0 ? (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {categories.map((category) => (
            <li
              key={category.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-overlay px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-body-md font-medium text-text-primary">
                  {category.name}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="chip">{directionLabel(category.direction)}</span>
                  <span
                    className={`chip ${category.isActive ? "chip-active" : "text-text-secondary"}`}
                  >
                    {category.isActive ? "ativa" : "inativa"}
                  </span>
                </div>
              </div>
              <form action={toggleCategoryFormAction} className="shrink-0">
                <input type="hidden" name="id" value={category.id} />
                <input
                  type="hidden"
                  name="isActive"
                  value={category.isActive ? "false" : "true"}
                />
                <button
                  type="submit"
                  className="btn-secondary tap-target px-3 text-body-sm"
                >
                  {category.isActive ? "Desativar" : "Ativar"}
                </button>
              </form>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
