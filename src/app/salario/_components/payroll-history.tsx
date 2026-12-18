import { formatCents, formatIsoDate } from "@/lib/format/currency";
import { formatCompetence } from "../_lib/money";
import type { PayrollRunRow } from "../_lib/queries";

/**
 * Payroll run history — newest competence first. Values come from
 * `payroll_runs` under RLS; this component only formats.
 */
export function PayrollHistory({ runs }: { runs: PayrollRunRow[] }) {
  return (
    <section className="card" aria-labelledby="payroll-history-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="label-mono">histórico</p>
          <h2 id="payroll-history-heading" className="mt-2 text-headline-sm">
            Runs de folha
          </h2>
        </div>
        <p className="label-mono" aria-live="polite">
          {runs.length} {runs.length === 1 ? "run" : "runs"}
        </p>
      </div>

      {runs.length === 0 ? (
        <div className="mt-8 rounded-xl border border-dashed border-border-prominent px-6 py-12 text-center">
          <p className="text-body-md text-text-primary">Nenhum holerite salvo ainda.</p>
          <p className="mt-1 text-body-sm text-text-secondary">
            Preencha o formulário acima e calcule o primeiro líquido.
          </p>
        </div>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="data-table min-w-[760px]">
            <thead>
              <tr>
                <th scope="col" className="pr-3">
                  competência
                </th>
                <th scope="col" className="pr-3 text-right">
                  bruto
                </th>
                <th scope="col" className="pr-3 text-right">
                  vale
                </th>
                <th scope="col" className="pr-3 text-right">
                  inss
                </th>
                <th scope="col" className="pr-3 text-right">
                  irrf
                </th>
                <th scope="col" className="pr-3 text-right">
                  saúde
                </th>
                <th scope="col" className="pr-3 text-right">
                  dental
                </th>
                <th scope="col" className="pr-3 text-right">
                  líquido
                </th>
                <th scope="col" className="text-right">
                  salvo em
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <th
                    scope="row"
                    className="whitespace-nowrap pr-3 font-mono text-body-sm font-medium text-text-secondary"
                  >
                    {formatCompetence(run.competence)}
                  </th>
                  <td className="whitespace-nowrap pr-3 text-right text-body-sm font-semibold tabular-nums">
                    {formatCents(run.grossCents)}
                  </td>
                  <td className="whitespace-nowrap pr-3 text-right text-body-sm font-semibold tabular-nums text-error">
                    {formatCents(run.valeCents)}
                  </td>
                  <td className="whitespace-nowrap pr-3 text-right text-body-sm font-semibold tabular-nums text-error">
                    {formatCents(run.inssCents)}
                  </td>
                  <td className="whitespace-nowrap pr-3 text-right text-body-sm font-semibold tabular-nums text-error">
                    {formatCents(run.irrfCents)}
                  </td>
                  <td className="whitespace-nowrap pr-3 text-right text-body-sm font-semibold tabular-nums text-error">
                    {formatCents(run.healthCents)}
                  </td>
                  <td className="whitespace-nowrap pr-3 text-right text-body-sm font-semibold tabular-nums text-error">
                    {formatCents(run.dentalCents)}
                  </td>
                  <td className="whitespace-nowrap pr-3 text-right text-body-sm font-semibold tabular-nums text-primary">
                    {formatCents(run.netCents)}
                  </td>
                  <td className="whitespace-nowrap text-right font-mono text-body-sm text-text-secondary">
                    {formatIsoDate(run.createdAt.slice(0, 10))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
