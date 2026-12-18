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
          <h2 id="lotes-heading" className="mt-1 text-headline-sm">
            Últimos lotes
          </h2>
        </div>
        <span className="label-mono" aria-live="polite">
          {batches.length} {batches.length === 1 ? "lote" : "lotes"}
        </span>
      </div>

      {batches.length === 0 ? (
        <p className="mt-4 text-body-sm text-text-secondary">
          Nenhum lote de importação registrado ainda.
        </p>
      ) : (
        <>
          <div className="mt-3 hidden overflow-x-auto lg:block">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-border-prominent">
                  <th scope="col" className="label-mono py-2 pr-3">
                    Quando
                  </th>
                  <th scope="col" className="label-mono py-2 pr-3">
                    Tipo
                  </th>
                  <th scope="col" className="label-mono py-2 pr-3">
                    Arquivo
                  </th>
                  <th scope="col" className="label-mono py-2 pr-3 text-right">
                    Linhas
                  </th>
                  <th scope="col" className="label-mono py-2 pr-3 text-right">
                    Inseridas
                  </th>
                  <th scope="col" className="label-mono py-2 pr-3 text-right">
                    Duplicadas
                  </th>
                  <th scope="col" className="label-mono py-2 text-right">
                    Erros
                  </th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.id} className="border-b border-border-subtle">
                    <td className="whitespace-nowrap py-2 pr-3 font-mono text-body-sm text-text-secondary">
                      {shortDate(batch.createdAt)}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3">
                      <Badge variant="quiet">{batch.kind}</Badge>
                    </td>
                    <td className="max-w-xs py-2 pr-3 text-body-sm text-text-primary">
                      <span className="break-words">{batch.filename}</span>
                    </td>
                    <td className="py-2 pr-3 text-right font-mono text-body-sm text-text-secondary">
                      {batch.lines}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono text-body-sm text-primary">
                      {batch.imported}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono text-body-sm text-text-secondary">
                      {batch.duplicates}
                    </td>
                    <td
                      className={`py-2 text-right font-mono text-body-sm ${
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
                className="rounded-lg border border-border-subtle bg-surface-raised p-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="label-mono">{shortDate(batch.createdAt)}</p>
                    <p className="mt-1 break-words text-body-sm text-text-primary">
                      {batch.filename}
                    </p>
                  </div>
                  <Badge variant="quiet">{batch.kind}</Badge>
                </div>
                <dl className="mt-2 grid grid-cols-4 gap-2 text-body-sm">
                  <div>
                    <dt className="label-mono">Linhas</dt>
                    <dd className="mt-0.5 font-mono text-text-secondary">
                      {batch.lines}
                    </dd>
                  </div>
                  <div>
                    <dt className="label-mono">Inser.</dt>
                    <dd className="mt-0.5 font-mono text-primary">{batch.imported}</dd>
                  </div>
                  <div>
                    <dt className="label-mono">Dupl.</dt>
                    <dd className="mt-0.5 font-mono text-text-secondary">
                      {batch.duplicates}
                    </dd>
                  </div>
                  <div>
                    <dt className="label-mono">Erros</dt>
                    <dd
                      className={`mt-0.5 font-mono ${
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
