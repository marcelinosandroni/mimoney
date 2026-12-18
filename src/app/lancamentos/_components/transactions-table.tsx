import { Badge } from "@/shared/ui/badge";
import {
  ANNULLED_LABEL,
  type BadgeReference,
  type LancamentoBadgeInfo,
  TRANSFER_KPI_NOTE,
  TRANSFER_LABEL,
} from "../_lib/badges";
import { formatDate, formatSignedCents } from "../_lib/format";
import type { LancamentoViewRow } from "../_lib/queries";
import { buildLancamentosHref, type LancamentosFilters } from "../_lib/schema";
import { DeleteTransactionForm } from "./delete-transaction-form";

interface TransactionsTableProps {
  rows: LancamentoViewRow[];
  badges: ReadonlyMap<string, LancamentoBadgeInfo>;
  filters: LancamentosFilters;
}

function ReferenceText({ reference }: { reference: BadgeReference }) {
  return (
    <span
      className="max-w-full break-words text-body-sm text-text-secondary"
      data-ref-id={reference.id}
    >
      {reference.label}
    </span>
  );
}

function RowBadges({
  row,
  info,
}: {
  row: LancamentoViewRow;
  info: LancamentoBadgeInfo | undefined;
}) {
  if (!info) {
    if (!row.isRefund && row.transferId === null) return null;
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {row.isRefund ? <Badge variant="outline">estorno</Badge> : null}
        {row.transferId ? <Badge variant="accent">{TRANSFER_LABEL}</Badge> : null}
      </span>
    );
  }

  const hasBadges =
    info.isRefund ||
    info.isTransfer ||
    info.annulled ||
    info.purchaseRefundRefs.length > 0;
  if (!hasBadges) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {info.isRefund && info.refundLabel ? (
        <Badge variant={info.refundPaired ? "outline" : "quiet"}>
          {info.refundLabel}
        </Badge>
      ) : null}
      {info.purchaseRefundRefs.map((reference) => (
        <Badge key={reference.id} variant="outline" className="max-w-full">
          {reference.label}
        </Badge>
      ))}
      {info.annulled ? (
        <Badge variant="quiet" className="text-error">
          {info.annulledLabel ?? ANNULLED_LABEL}
        </Badge>
      ) : null}
      {info.isTransfer ? (
        <>
          <Badge variant="accent">{info.transferLabel ?? TRANSFER_LABEL}</Badge>
          <span className="text-label-mono text-text-secondary">
            {info.transferKpiNote ?? TRANSFER_KPI_NOTE}
          </span>
        </>
      ) : null}
      {info.refundPurchase ? <ReferenceText reference={info.refundPurchase} /> : null}
      {info.transferCounterpart ? (
        <ReferenceText reference={info.transferCounterpart} />
      ) : null}
    </div>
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

function Amount({ row, annulled }: { row: LancamentoViewRow; annulled: boolean }) {
  if (annulled) {
    return (
      <span className="inline-flex flex-col items-end whitespace-nowrap font-mono text-body-sm">
        <span
          className="text-text-secondary line-through"
          title={`Valor original ${formatSignedCents(row.direction, row.amountCents)} — compra anulada`}
        >
          {formatSignedCents(row.direction, row.amountCents)}
        </span>
        <span className="text-label-mono text-text-secondary">líquido R$ 0,00</span>
      </span>
    );
  }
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
export function TransactionsTable({ rows, badges, filters }: TransactionsTableProps) {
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
            {rows.map((row) => {
              const info = badges.get(row.id);
              return (
                <tr
                  key={row.id}
                  className="border-b border-border-subtle align-top"
                  data-row-id={row.id}
                  data-annulled={info?.annulled ? "true" : undefined}
                  data-transfer={info?.isTransfer ? "true" : undefined}
                >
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
                      <RowBadges row={row} info={info} />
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
                    <Amount row={row} annulled={info?.annulled === true} />
                  </td>
                  <td className="py-2 pl-2">
                    <div className="flex items-start justify-end gap-1">
                      <RowActions row={row} filters={filters} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 lg:hidden">
        {rows.map((row) => {
          const info = badges.get(row.id);
          return (
            <li
              key={row.id}
              className="rounded-lg border border-border-subtle bg-surface-raised p-4"
              data-row-id={row.id}
              data-annulled={info?.annulled ? "true" : undefined}
              data-transfer={info?.isTransfer ? "true" : undefined}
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
                <Amount row={row} annulled={info?.annulled === true} />
              </div>

              <div className="mt-2">
                <RowBadges row={row} info={info} />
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
          );
        })}
      </ul>
    </>
  );
}
