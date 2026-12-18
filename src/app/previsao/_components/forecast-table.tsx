import type { ForecastLine } from "@/lib/domain/forecast";
import { formatCents, formatIsoDateShort } from "@/lib/format/currency";

function itemLabel(line: ForecastLine): string {
  if (line.itens.length === 0) return "—";
  return line.itens
    .map((item) => `${item.label}${item.direction === "in" ? " (+)" : " (−)"}`)
    .join(" · ");
}

/**
 * Day-by-day table 19/12→31/12 with the running cash balance. Values come
 * straight from `ForecastLine` (domain); this component only formats them.
 */
export function ForecastTable({
  lines,
  asOfDate,
  dinheiroBaseFinalCents,
  deltaCents,
  scenarioLabel,
}: {
  lines: ForecastLine[];
  asOfDate: string;
  dinheiroBaseFinalCents: number;
  deltaCents: number;
  scenarioLabel: string;
}) {
  const totalEntradas = lines.reduce((sum, line) => sum + line.entradasCents, 0);
  const totalSaidas = lines.reduce((sum, line) => sum + line.saidasCents, 0);
  const firstDate = lines[0]?.date ?? asOfDate;
  const lastDate = lines.at(-1)?.date ?? asOfDate;

  return (
    <section className="card" aria-labelledby="forecast-table-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="label-mono">dia a dia</p>
          <h2 id="forecast-table-heading" className="mt-1 text-headline-sm">
            {formatIsoDateShort(firstDate)} → {formatIsoDateShort(lastDate)} · saldo
            acumulado
          </h2>
        </div>
        <span className="label-mono">
          saldo inicial {formatIsoDateShort(asOfDate)} · dinheiro
        </span>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead>
            <tr className="border-b border-border-prominent">
              <th scope="col" className="label-mono py-2 pr-3">
                data
              </th>
              <th scope="col" className="label-mono py-2 pr-3">
                itens
              </th>
              <th scope="col" className="label-mono py-2 pr-3 text-right">
                entradas
              </th>
              <th scope="col" className="label-mono py-2 pr-3 text-right">
                saídas
              </th>
              <th scope="col" className="label-mono py-2 text-right">
                saldo
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.date} className="border-b border-border-subtle align-top">
                <th
                  scope="row"
                  className="whitespace-nowrap py-2 pr-3 font-mono text-body-sm font-medium text-text-secondary"
                >
                  {formatIsoDateShort(line.date)}
                </th>
                <td className="py-2 pr-3 text-body-sm text-text-secondary">
                  {itemLabel(line)}
                </td>
                <td
                  className={`whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm ${
                    line.entradasCents > 0 ? "text-primary" : "text-text-secondary"
                  }`}
                >
                  {line.entradasCents > 0 ? `+ ${formatCents(line.entradasCents)}` : "—"}
                </td>
                <td
                  className={`whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm ${
                    line.saidasCents > 0 ? "text-error" : "text-text-secondary"
                  }`}
                >
                  {line.saidasCents > 0 ? `− ${formatCents(line.saidasCents)}` : "—"}
                </td>
                <td className="whitespace-nowrap py-2 text-right font-mono text-body-sm text-text-primary">
                  {formatCents(line.saldoCents)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border-prominent">
              <th scope="row" colSpan={2} className="label-mono py-2 pr-3">
                total do período
              </th>
              <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-primary">
                + {formatCents(totalEntradas)}
              </td>
              <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-error">
                − {formatCents(totalSaidas)}
              </td>
              <td className="whitespace-nowrap py-2 text-right font-mono text-body-sm font-semibold text-primary">
                {formatCents(dinheiroBaseFinalCents)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {deltaCents !== 0 ? (
        <p className="mt-3 text-body-sm text-text-secondary">
          A tabela diária é o cenário base. O cenário ativo (“{scenarioLabel}”) ajusta o
          dinheiro de 31/12 em {deltaCents < 0 ? "−" : "+"}{" "}
          {formatCents(Math.abs(deltaCents))} — dinheiro final com cenário:{" "}
          <span className="font-mono text-text-primary">
            {formatCents(dinheiroBaseFinalCents + deltaCents)}
          </span>
          .
        </p>
      ) : null}

      <p className="mt-3 text-body-sm text-text-secondary">
        Saldo acumulado só em dinheiro (caixa + banco + liquidez). As cargas dos cartões
        aparecem em linha própria abaixo e no waterfall — nunca entram nesta tabela.
      </p>
    </section>
  );
}
