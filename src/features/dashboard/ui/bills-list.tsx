import { formatCentsRange, formatIsoDateShort } from "@/lib/format/currency";
import type { UpcomingBill } from "../snapshot";

function dueLabel(bill: UpcomingBill): string {
  const abs = Math.abs(bill.daysUntil);
  const days = `${abs} ${abs === 1 ? "dia" : "dias"}`;
  if (bill.urgency === "vencida") {
    return bill.kind === "pagar" ? `vencida há ${days}` : `atrasada há ${days}`;
  }
  if (bill.urgency === "hoje") {
    return bill.kind === "pagar" ? "vence hoje" : "recebe hoje";
  }
  if (bill.kind === "pagar") {
    return bill.daysUntil === 1 ? "vence amanhã" : `vence em ${days}`;
  }
  return bill.daysUntil === 1 ? "recebe amanhã" : `recebe em ${days}`;
}

/** Short list: overdue first, then the soonest open bills. */
export function BillsList({ bills }: { bills: UpcomingBill[] }) {
  return (
    <section className="card" aria-labelledby="bills-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <p className="label-mono">contas</p>
          <h2 id="bills-heading" className="mt-2 text-headline-sm">
            Vencendo e próximas
          </h2>
        </div>
        <span className="label-mono">{bills.length} em aberto com data</span>
      </div>

      {bills.length === 0 ? (
        <p className="mt-4 text-body-sm text-text-secondary">
          Nenhuma conta em aberto com vencimento.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-border-subtle">
          {bills.map((bill) => (
            <li key={bill.id} className="flex items-start justify-between gap-4 py-4">
              <div className="min-w-0">
                <p className="text-body-md text-text-primary">{bill.description}</p>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="label-mono">{formatIsoDateShort(bill.dueOn)}</span>
                  <span
                    className={`label-mono ${bill.urgency === "vencida" ? "text-error" : ""}`}
                  >
                    {dueLabel(bill)}
                  </span>
                  <span className="label-mono">
                    {bill.kind === "pagar" ? "pagar" : "receber"}
                  </span>
                </p>
              </div>
              <span className="shrink-0 whitespace-nowrap text-body-sm font-semibold tabular-nums text-text-primary">
                {formatCentsRange(bill.amountMinCents, bill.amountMaxCents)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-5 text-body-sm text-text-secondary">
        Ordem: vencidas primeiro, depois as mais próximas. Valores de contas com faixa vão
        de mínimo a máximo.
      </p>
    </section>
  );
}
