import { formatCents, formatIsoDateShort } from "@/lib/format/currency";
import type { DailyPoint } from "../snapshot";

/**
 * Daily entries vs exits as CSS bars (no chart dependency). Every value shown
 * is already computed by the domain; this component only scales bar heights.
 */
export function DailyChart({ points }: { points: DailyPoint[] }) {
  const maxCents = Math.max(
    1,
    ...points.map((point) => Math.max(point.entriesCents, point.exitsCents)),
  );
  const totalEntries = points.reduce((total, point) => total + point.entriesCents, 0);
  const totalExits = points.reduce((total, point) => total + point.exitsCents, 0);
  const columns = `repeat(${points.length}, minmax(0, 1fr))`;

  return (
    <section className="card" aria-labelledby="daily-chart-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="label-mono">série diária</p>
          <h2 id="daily-chart-heading" className="mt-1 text-headline-sm">
            Entradas x saídas por dia
          </h2>
        </div>
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-2 text-body-sm text-text-secondary">
            <span
              className="inline-block h-3 w-3 rounded-sm bg-primary"
              aria-hidden="true"
            />
            Entradas
          </span>
          <span className="flex items-center gap-2 text-body-sm text-text-secondary">
            <span
              className="inline-block h-3 w-3 rounded-sm bg-text-muted"
              aria-hidden="true"
            />
            Saídas
          </span>
        </div>
      </div>

      <div
        className="mt-6 grid h-48 items-stretch gap-1"
        style={{ gridTemplateColumns: columns }}
        role="img"
        aria-label={`Gráfico diário: entradas somam ${formatCents(totalEntries)} e saídas somam ${formatCents(totalExits)} no período.`}
      >
        {points.map((point) => {
          const entriesHeight =
            point.entriesCents > 0
              ? `${Math.max(2, (point.entriesCents / maxCents) * 100)}%`
              : "0%";
          const exitsHeight =
            point.exitsCents > 0
              ? `${Math.max(2, (point.exitsCents / maxCents) * 100)}%`
              : "0%";
          return (
            <div key={point.date} className="flex h-full flex-col justify-end">
              <div className="flex h-full items-end justify-center gap-0.5">
                <div
                  className="w-full min-w-0 max-w-2 rounded-t-sm bg-primary"
                  style={{ height: entriesHeight }}
                  title={`${formatIsoDateShort(point.date)} · entradas ${formatCents(point.entriesCents)}`}
                />
                <div
                  className="w-full min-w-0 max-w-2 rounded-t-sm bg-text-muted"
                  style={{ height: exitsHeight }}
                  title={`${formatIsoDateShort(point.date)} · saídas ${formatCents(point.exitsCents)}`}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div
        className="mt-2 grid gap-1"
        style={{ gridTemplateColumns: columns }}
        aria-hidden="true"
      >
        {points.map((point, index) => (
          <span key={point.date} className="label-mono text-center">
            {index % 3 === 0 || index === points.length - 1
              ? formatIsoDateShort(point.date)
              : ""}
          </span>
        ))}
      </div>

      <p className="mt-4 text-body-sm text-text-secondary">
        Saídas já líquidas de estornos e sem transferências internas. Pico diário:{" "}
        {formatCents(maxCents)}.
      </p>
    </section>
  );
}
