import { Badge } from "@/shared/ui/badge";
import { formatDate, formatSignedCents } from "../_lib/format";
import type { LancamentoViewRow } from "../_lib/queries";
import { buildLancamentosHref, type LancamentosFilters } from "../_lib/schema";
import { DeleteTransactionForm } from "./delete-transaction-form";

interface TransactionsTableProps {
  rows: LancamentoViewRow[];
  filters: LancamentosFilters;
}

function RowBadges({ row }: { row: LancamentoViewRow }) {
  if (!row.isRefund && !row.transferId) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {row.isRefund ? <Badge variant="outline">estorno</Badge> : null}
      {row.transferId ? <Badge variant="accent">transferência</Badge> : null}
    </span>
  );
}

function RowActions({
  row,
  filters,
}: {
  row: LancamentoViewRow;
  filters: LancamentosFilters;
}) {
  return (
    <>
      {row.transferId ? null : (
        <a
          href={`${buildLancamentosHref(filters, { editId: row.id })}#formulario`}
          className="btn-ghost tap-target whitespace-nowrap"
          aria-label={`Editar ${row.description}`}
        >
          Editar
        </a>
      )}
      <DeleteTransactionForm
        id={row.id}
        description={row.description}
        isTransfer={row.transferId !== null}
      />
    </>
  );
}

function Amount({ row }: { row: LancamentoViewRow }) {
  return (
    <span
      className={`whitespace-nowrap font-mono text-body-sm ${
        row.direction === "in" ? "text-primary" : "text-error"
      }`}
    >
      {formatSignedCents(row.direction, row.amountCents)}
    </span>
  );
}

/**
 * Ledger list: table on desktop, stacked cards below `lg`. Both views render
 * the same rows/client actions; only the layout changes.
 */
export function TransactionsTable({ rows, filters }: TransactionsTableProps) {
  return (
    <>
      <div className="hidden overflow-x-auto lg:block">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-border-prominent">
              <th scope="col" className="label-mono py-3 pr-4">
                Data
              </th>
              <th scope="col" className="label-mono py-3 pr-4">
                Descrição
              </th>
              <th scope="col" className="label-mono py-3 pr-4">
                Categoria
              </th>
              <th scope="col" className="label-mono py-3 pr-4">
                Conta
              </th>
              <th scope="col" className="label-mono py-3 pr-4">
                Direção
              </th>
              <th scope="col" className="label-mono py-3 pr-4 text-right">
                Valor
              </th>
              <th scope="col" className="label-mono py-3 text-right">
                Ações
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-border-subtle align-top">
                <td className="whitespace-nowrap py-3 pr-4 font-mono text-body-sm text-text-secondary">
                  {formatDate(row.occurredOn)}
                </td>
                <td className="max-w-md py-3 pr-4">
                  <p className="break-words text-body-sm text-text-primary">
                    {row.description}
                  </p>
                  {row.detail ? (
                    <p className="mt-0.5 break-words text-body-sm text-text-secondary">
                      {row.detail}
                    </p>
                  ) : null}
                  <div className="mt-1.5">
                    <RowBadges row={row} />
                  </div>
                </td>
                <td className="py-3 pr-4 text-body-sm text-text-secondary">
                  {row.categoryName ?? "—"}
                </td>
                <td className="whitespace-nowrap py-3 pr-4 text-body-sm text-text-secondary">
                  {row.accountName}
                </td>
                <td className="whitespace-nowrap py-3 pr-4">
                  <span className="label-mono">
                    {row.direction === "in" ? "Entrada" : "Saída"}
                  </span>
                </td>
                <td className="py-3 pr-4 text-right">
                  <Amount row={row} />
                </td>
                <td className="py-2 pl-2">
                  <div className="flex items-start justify-end gap-1">
                    <RowActions row={row} filters={filters} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 lg:hidden">
        {rows.map((row) => (
          <li
            key={row.id}
            className="rounded-lg border border-border-subtle bg-surface-raised p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="label-mono">{formatDate(row.occurredOn)}</p>
                <p className="mt-1 break-words text-body-md text-text-primary">
                  {row.description}
                </p>
                {row.detail ? (
                  <p className="mt-0.5 break-words text-body-sm text-text-secondary">
                    {row.detail}
                  </p>
                ) : null}
              </div>
              <Amount row={row} />
            </div>

            <div className="mt-2">
              <RowBadges row={row} />
            </div>

            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-body-sm">
              <div>
                <dt className="label-mono">Categoria</dt>
                <dd className="mt-0.5 break-words text-text-secondary">
                  {row.categoryName ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="label-mono">Conta</dt>
                <dd className="mt-0.5 break-words text-text-secondary">
                  {row.accountName}
                </dd>
              </div>
              <div>
                <dt className="label-mono">Direção</dt>
                <dd className="mt-0.5 text-text-secondary">
                  {row.direction === "in" ? "Entrada" : "Saída"}
                </dd>
              </div>
            </dl>

            <div className="mt-3 flex items-start justify-end gap-1 border-t border-border-subtle pt-2">
              <RowActions row={row} filters={filters} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
