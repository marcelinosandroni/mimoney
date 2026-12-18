import { formatCategoryLabel, formatCents, formatShare } from "@/lib/format/currency";
import type { CategoryBar } from "../snapshot";

/** Horizontal bars of exits by category (ranked, with share of realized exits). */
export function CategoryBars({ categories }: { categories: CategoryBar[] }) {
  return (
    <section className="card" aria-labelledby="categories-heading">
      <p className="label-mono">categorias</p>
      <h2 id="categories-heading" className="mt-2 text-headline-sm">
        Saídas por categoria
      </h2>

      {categories.length === 0 ? (
        <p className="mt-4 text-body-sm text-text-secondary">
          Nenhuma saída no período — os estornos anularam tudo.
        </p>
      ) : (
        <ol className="mt-6 flex flex-col gap-5">
          {categories.map((category) => {
            const width = `${Math.max(2, Math.min(100, category.share * 100))}%`;
            return (
              <li key={category.key}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-body-md text-text-primary">
                    {formatCategoryLabel(category.name)}
                  </span>
                  <span className="flex shrink-0 items-baseline gap-2 whitespace-nowrap">
                    <span className="text-body-sm font-semibold tabular-nums text-text-primary">
                      {formatCents(category.exitsCents)}
                    </span>
                    <span className="label-mono">{formatShare(category.share)}</span>
                  </span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded bg-surface-container-high">
                  <div
                    className="h-full rounded bg-primary"
                    style={{ width }}
                    aria-hidden="true"
                  />
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
