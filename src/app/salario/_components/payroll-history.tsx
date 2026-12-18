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
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="label-mono">histórico</p>
          <h2 id="payroll-history-heading" className="mt-1 text-headline-sm">
            Runs de folha
          </h2>
        </div>
        <p className="label-mono" aria-live="polite">
          {runs.length} {runs.length === 1 ? "run" : "runs"}
        </p>
      </div>

      {runs.length === 0 ? (
        <div className="mt-6 rounded-lg border border-dashed border-border-prominent px-6 py-10 text-center">
          <p className="text-body-md text-text-primary">Nenhum holerite salvo ainda.</p>
          <p className="mt-1 text-body-sm text-text-secondary">
            Preencha o formulário acima e calcule o primeiro líquido.
          </p>
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr className="border-b border-border-prominent">
                <th scope="col" className="label-mono py-2 pr-3">
                  competência
                </th>
                <th scope="col" className="label-mono py-2 pr-3 text-right">
                  bruto
                </th>
                <th scope="col" className="label-mono py-2 pr-3 text-right">
                  vale
                </th>
                <th scope="col" className="label-mono py-2 pr-3 text-right">
                  inss
                </th>
                <th scope="col" className="label-mono py-2 pr-3 text-right">
                  irrf
                </th>
                <th scope="col" className="label-mono py-2 pr-3 text-right">
                  saúde
                </th>
                <th scope="col" className="label-mono py-2 pr-3 text-right">
                  dental
                </th>
                <th scope="col" className="label-mono py-2 pr-3 text-right">
                  líquido
                </th>
                <th scope="col" className="label-mono py-2 text-right">
                  salvo em
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-b border-border-subtle">
                  <th
                    scope="row"
                    className="whitespace-nowrap py-2 pr-3 font-mono text-body-sm font-medium text-text-secondary"
                  >
                    {formatCompetence(run.competence)}
                  </th>
                  <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm">
                    {formatCents(run.grossCents)}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-error">
                    {formatCents(run.valeCents)}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-error">
                    {formatCents(run.inssCents)}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-error">
                    {formatCents(run.irrfCents)}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-error">
                    {formatCents(run.healthCents)}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-error">
                    {formatCents(run.dentalCents)}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm text-primary">
                    {formatCents(run.netCents)}
                  </td>
                  <td className="whitespace-nowrap py-2 text-right font-mono text-body-sm text-text-secondary">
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
