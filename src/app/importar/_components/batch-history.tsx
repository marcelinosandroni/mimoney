import { formatIsoDate } from "@/lib/format/currency";
import { Badge } from "@/shared/ui/badge";
import type { ImportBatchRow } from "../_lib/queries";

function shortDate(value: string): string {
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? formatIsoDate(day) : value;
}

/**
 * Last import batches recorded in `import_batches` (RLS scoped), newest first:
 * one row per CSV run with lines / imported / duplicates / errors.
 */
export function BatchHistory({ batches }: { batches: ImportBatchRow[] }) {
  return (
    <section className="card" aria-labelledby="lotes-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="label-mono">histórico</p>
          <h2 id="lotes-heading" className="mt-2 text-headline-sm">
            Últimos lotes
          </h2>
        </div>
        <span className="label-mono" aria-live="polite">
          {batches.length} {batches.length === 1 ? "lote" : "lotes"}
        </span>
      </div>

      {batches.length === 0 ? (
        <p className="mt-5 text-body-sm text-text-secondary">
          Nenhum lote de importação registrado ainda.
        </p>
      ) : (
        <>
          <div className="mt-3 hidden overflow-x-auto lg:block">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col" className="pr-3">
                    Quando
                  </th>
                  <th scope="col" className="pr-3">
                    Tipo
                  </th>
                  <th scope="col" className="pr-3">
                    Arquivo
                  </th>
                  <th scope="col" className="pr-3 text-right">
                    Linhas
                  </th>
                  <th scope="col" className="pr-3 text-right">
                    Inseridas
                  </th>
                  <th scope="col" className="pr-3 text-right">
                    Duplicadas
                  </th>
                  <th scope="col" className="text-right">
                    Erros
                  </th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.id}>
                    <td className="whitespace-nowrap pr-3 font-mono text-body-sm text-text-secondary">
                      {shortDate(batch.createdAt)}
                    </td>
                    <td className="whitespace-nowrap pr-3">
                      <Badge variant="quiet">{batch.kind}</Badge>
                    </td>
                    <td className="max-w-xs pr-3 text-body-md text-text-primary">
                      <span className="break-words">{batch.filename}</span>
                    </td>
                    <td className="pr-3 text-right text-body-sm font-semibold tabular-nums text-text-secondary">
                      {batch.lines}
                    </td>
                    <td className="pr-3 text-right text-body-sm font-semibold tabular-nums text-primary">
                      {batch.imported}
                    </td>
                    <td className="pr-3 text-right text-body-sm font-semibold tabular-nums text-text-secondary">
                      {batch.duplicates}
                    </td>
                    <td
                      className={`text-right text-body-sm font-semibold tabular-nums ${
                        batch.errors.length > 0 ? "text-error" : "text-text-secondary"
                      }`}
                    >
                      {batch.errors.length}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="mt-3 flex flex-col gap-3 lg:hidden">
            {batches.map((batch) => (
              <li
                key={batch.id}
                className="rounded-xl border border-border-subtle bg-surface-overlay/40 p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="label-mono">{shortDate(batch.createdAt)}</p>
                    <p className="mt-1.5 break-words text-body-md text-text-primary">
                      {batch.filename}
                    </p>
                  </div>
                  <Badge variant="quiet">{batch.kind}</Badge>
                </div>
                <dl className="mt-3 grid grid-cols-4 gap-2 text-body-sm">
                  <div>
                    <dt className="label-mono">Linhas</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-text-secondary">
                      {batch.lines}
                    </dd>
                  </div>
                  <div>
                    <dt className="label-mono">Inser.</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-primary">
                      {batch.imported}
                    </dd>
                  </div>
                  <div>
                    <dt className="label-mono">Dupl.</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-text-secondary">
                      {batch.duplicates}
                    </dd>
                  </div>
                  <div>
                    <dt className="label-mono">Erros</dt>
                    <dd
                      className={`mt-0.5 font-semibold tabular-nums ${
                        batch.errors.length > 0 ? "text-error" : "text-text-secondary"
                      }`}
                    >
                      {batch.errors.length}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
