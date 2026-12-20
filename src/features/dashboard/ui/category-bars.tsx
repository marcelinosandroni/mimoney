import { formatCategoryLabel, formatCents, formatShare } from "@/lib/format/currency";
import { Donut } from "@/shared/ui";
import type { CategoryBar } from "../snapshot";

/**
 * Saídas por categoria — a donut of the share + the ranked horizontal bars.
 * Every value is already computed by the snapshot; this component only scales
 * widths and passes slices to the shared Donut (carbon tokens only).
 */
export function CategoryBars({ categories }: { categories: CategoryBar[] }) {
  const totalExitsCents = categories.reduce(
    (total, category) => total + category.exitsCents,
    0,
  );
  const donutSlices = categories.map((category) => ({
    key: category.key,
    label: formatCategoryLabel(category.name),
    value: category.exitsCents,
    share: category.share,
  }));
  const donutLabel =
    categories.length > 0
      ? `Donut de saídas por categoria: ${categories
          .map(
            (category) =>
              `${formatCategoryLabel(category.name)} ${formatShare(category.share)}`,
          )
          .join(", ")}`
      : "Donut de saídas por categoria: sem saídas no período";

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
        <>
          <div className="mt-6 flex flex-col items-center gap-2">
            <Donut
              slices={donutSlices}
              centerValue={formatCents(totalExitsCents)}
              centerLabel="saídas"
              ariaLabel={donutLabel}
              className="w-36"
            />
            <p className="label-mono">
              {categories.length} {categories.length === 1 ? "categoria" : "categorias"} ·
              total das saídas
            </p>
          </div>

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
        </>
      )}
    </section>
  );
}
