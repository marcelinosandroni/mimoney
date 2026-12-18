import { formatCents } from "@/lib/format/currency";
import type { WaterfallBar, WaterfallKind } from "../forecast-view";

const FILL: Record<WaterfallKind, string> = {
  base: "bg-text-secondary",
  out: "bg-error",
  in: "bg-tertiary",
  card: "bg-text-muted",
  total: "bg-primary",
};

function barValue(bar: WaterfallBar): string {
  if (bar.kind === "out" || bar.direction === "down") {
    return `− ${formatCents(bar.amountCents)}`;
  }
  if (bar.kind === "in" || bar.direction === "up") {
    return `+ ${formatCents(bar.amountCents)}`;
  }
  return formatCents(bar.amountCents);
}

/**
 * Horizontal waterfall in pure CSS: every bar is positioned on the same zero
 * scale (`startCents` → `endCents`), both already computed by the domain view.
 * Outflows and card loads draw in their own colours; cards sit after the cash
 * bar so the money and the card buckets never blend.
 */
export function Waterfall({ bars }: { bars: WaterfallBar[] }) {
  const scale = Math.max(1, ...bars.map((bar) => bar.endCents));
  const pct = (cents: number) => `${(Math.max(0, cents) / scale) * 100}%`;

  return (
    <section className="card" aria-labelledby="waterfall-heading">
      <p className="label-mono">waterfall</p>
      <h2 id="waterfall-heading" className="mt-1 text-headline-sm">
        Do disponível ao total de 31/12
      </h2>

      <ol className="mt-5 flex flex-col gap-4">
        {bars.map((bar) => {
          const width = ((bar.endCents - bar.startCents) / scale) * 100;
          const isTotal = bar.kind === "total";
          return (
            <li key={bar.key}>
              <div className="flex items-baseline justify-between gap-3">
                <span
                  className={`text-body-sm ${
                    isTotal ? "font-semibold text-text-primary" : "text-text-secondary"
                  }`}
                >
                  {bar.label}
                </span>
                <span
                  className={`whitespace-nowrap font-mono text-body-sm ${
                    bar.kind === "out"
                      ? "text-error"
                      : isTotal
                        ? "font-semibold text-primary"
                        : bar.kind === "card"
                          ? "text-text-secondary"
                          : "text-text-primary"
                  }`}
                >
                  {barValue(bar)}
                </span>
              </div>
              <div className="relative mt-1 h-3 w-full overflow-hidden rounded-sm bg-surface-container-high">
                <div
                  className={`absolute inset-y-0 rounded-sm ${FILL[bar.kind]}`}
                  style={{
                    left: pct(bar.startCents),
                    width: width > 0 ? `${Math.max(0.5, width)}%` : "0%",
                  }}
                />
              </div>
            </li>
          );
        })}
      </ol>

      <p className="mt-4 text-body-sm text-text-secondary">
        Barras na mesma escala em reais. Saídas em vermelho, entradas em verde claro e
        cartões em barra própria — cartões não somam no dinheiro.
      </p>
    </section>
  );
}
