import { formatCents, formatIsoDateShort } from "@/lib/format/currency";
import { cumulativeSeries } from "@/shared/lib/chart-geometry";
import { Sparkline } from "@/shared/ui";
import type { DailyPoint } from "../snapshot";

/**
 * Daily entries vs exits as CSS bars (no chart dependency). Every value shown
 * is already computed by the domain; this component only scales bar heights.
 * Entries are lime, exits carry the error signal — the same semantic the
 * forecast waterfall and table use.
 */
export function DailyChart({ points }: { points: DailyPoint[] }) {
  const maxCents = Math.max(
    1,
    ...points.map((point) => Math.max(point.entriesCents, point.exitsCents)),
  );
  const totalEntries = points.reduce((total, point) => total + point.entriesCents, 0);
  const totalExits = points.reduce((total, point) => total + point.exitsCents, 0);
  const totalNet = totalEntries - totalExits;
  const cumulativeNet = cumulativeSeries(
    points.map((point) => point.entriesCents - point.exitsCents),
  );
  const columns = `repeat(${points.length}, minmax(0, 1fr))`;

  return (
    <section className="card" aria-labelledby="daily-chart-heading">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="label-mono">série diária</p>
          <h2 id="daily-chart-heading" className="mt-2 text-headline-sm">
            Entradas x saídas por dia
          </h2>
        </div>
        <div className="flex items-center gap-4 pt-1">
          <span className="flex items-center gap-2 text-body-sm text-text-secondary">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm bg-primary"
              aria-hidden="true"
            />
            Entradas
          </span>
          <span className="flex items-center gap-2 text-body-sm text-text-secondary">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm bg-error"
              aria-hidden="true"
            />
            Saídas
          </span>
        </div>
      </div>

      <div
        className="mt-8 grid h-56 items-stretch gap-1 border-b border-border-subtle pb-px"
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
              <div className="flex h-full items-end justify-center gap-1">
                <div
                  className="w-full min-w-0 max-w-3 rounded-t bg-primary transition-opacity hover:opacity-80"
                  style={{ height: entriesHeight }}
                  title={`${formatIsoDateShort(point.date)} · entradas ${formatCents(point.entriesCents)}`}
                />
                <div
                  className="w-full min-w-0 max-w-3 rounded-t bg-error/80 transition-opacity hover:opacity-100"
                  style={{ height: exitsHeight }}
                  title={`${formatIsoDateShort(point.date)} · saídas ${formatCents(point.exitsCents)}`}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div
        className="mt-3 grid gap-1"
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

      <div
        className="mt-6 flex flex-col gap-2 rounded-lg border border-border-subtle bg-surface-overlay/40 px-4 py-3 sm:flex-row sm:items-center sm:gap-6"
        data-testid="cumulative-strip"
      >
        <div className="shrink-0">
          <p className="label-mono">sobra acumulada</p>
          <p className="mt-1 text-body-md font-bold tabular-nums text-text-primary">
            {formatCents(totalNet)}
          </p>
        </div>
        <div className="min-w-0 flex-1">
          <Sparkline
            values={cumulativeNet}
            label={`Sobra acumulada dia a dia no período: termina em ${formatCents(totalNet)}`}
            tone="secondary"
            height={36}
          />
        </div>
      </div>

      <p className="mt-5 text-body-sm text-text-secondary">
        Saídas já líquidas de estornos e sem transferências internas. Pico diário:{" "}
        <span className="font-semibold tabular-nums text-text-primary">
          {formatCents(maxCents)}
        </span>
        .
      </p>
    </section>
  );
}
