import type { Bill } from "@/lib/domain/schemas";
import { formatCentsRange } from "@/lib/format/currency";
import { canPayBill, type PayAccountOption, type PayCategoryOption } from "../_lib/pay";
import {
  type ContasView,
  dueLabel,
  kindLabel,
  priorityLabel,
  recurrenceLabel,
  statusLabel,
} from "../_lib/view";
import { PayBillForm } from "./pay-bill-form";

export interface BillPayOptions {
  accounts: PayAccountOption[];
  categories: PayCategoryOption[];
  today: string;
}

function BillRow({ bill, payOptions }: { bill: Bill; payOptions: BillPayOptions }) {
  return (
    <li className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-4">
      <div className="min-w-0">
        <p className="text-body-sm text-text-primary">{bill.description}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] leading-4 text-text-muted">
          <span
            className={bill.kind === "pagar" ? "text-text-secondary" : "text-primary"}
          >
            {kindLabel(bill.kind)}
          </span>
          <span>{statusLabel(bill.status)}</span>
          <span>{priorityLabel(bill.priority)}</span>
          <span>{recurrenceLabel(bill.recurrence)}</span>
          <span>{dueLabel(bill.dueOn)}</span>
        </p>
        {bill.note ? (
          <p className="mt-1 line-clamp-2 text-body-sm text-text-secondary">
            {bill.note}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <span className="whitespace-nowrap font-mono text-body-sm text-text-primary sm:text-right">
          {formatCentsRange(bill.amountMinCents, bill.amountMaxCents)}
        </span>
        {canPayBill(bill) ? (
          <PayBillForm
            bill={bill}
            accounts={payOptions.accounts}
            categories={payOptions.categories}
            today={payOptions.today}
          />
        ) : bill.status === "pago" || bill.status === "recebido" ? (
          <span className="label-mono" data-pay-linked={bill.paidTransactionId ?? ""}>
            {bill.paidTransactionId
              ? bill.status === "pago"
                ? "pago · lançamento vinculado"
                : "recebido · lançamento vinculado"
              : bill.status}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** Bills grouped by status, each group ordered by priority then due date. */
export function BillsByStatus({
  view,
  payOptions,
}: {
  view: ContasView;
  payOptions: BillPayOptions;
}) {
  if (view.groups.length === 0) {
    return (
      <section className="card mt-4" aria-label="Nenhum título encontrado">
        <p className="label-mono">vazio</p>
        <h2 className="mt-1 text-headline-sm">Nenhum título nesse status.</h2>
        <p className="mt-2 max-w-xl text-body-sm text-text-secondary">
          Ajuste o filtro para voltar a ver todos os títulos agrupados por status e
          prioridade.
        </p>
        <a href="/contas" className="btn-secondary tap-target mt-4">
          Ver todos os status
        </a>
      </section>
    );
  }

  return (
    <div className="mt-4 flex flex-col gap-4">
      {view.groups.map((group) => (
        <section
          key={group.status}
          className="card"
          aria-labelledby={`status-${group.status}-heading`}
          data-status={group.status}
        >
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div>
              <p className="label-mono">
                status · {group.outsideCash ? "fora do caixa" : "no caixa"}
              </p>
              <h2
                id={`status-${group.status}-heading`}
                className="mt-1 flex flex-wrap items-baseline gap-2 text-headline-sm"
              >
                {group.label}
                <span className="label-mono">
                  {group.count} {group.count === 1 ? "título" : "títulos"}
                </span>
              </h2>
              <p className="mt-1 text-body-sm text-text-secondary">{group.hint}</p>
            </div>
            <p className="whitespace-nowrap font-mono text-body-sm text-text-primary">
              {group.outsideCash ? "soma fora do caixa " : "soma do grupo "}
              {formatCentsRange(group.minCents, group.maxCents)}
            </p>
          </div>

          <ul className="mt-3 divide-y divide-border-subtle">
            {group.bills.map((bill) => (
              <BillRow key={bill.id} bill={bill} payOptions={payOptions} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
