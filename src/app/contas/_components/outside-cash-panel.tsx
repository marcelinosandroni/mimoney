import { formatCentsRange, formatIsoDate } from "@/lib/format/currency";
import { type OutsideCashPanel, statusLabel } from "../_lib/view";

/**
 * Separate panel for commitments that stay outside cash (§3.8). It is
 * deliberately not a KPI card: nothing here is summed into saldo or the
 * dashboard/forecast numbers.
 */
export function OutsideCashPanelView({ panel }: { panel: OutsideCashPanel }) {
  return (
    <section
      id="fora-do-caixa"
      className="card mt-10 border-dashed border-border-prominent"
      aria-labelledby="fora-caixa-heading"
      data-outside-cash="panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="kicker">
            <span className="status-dot" aria-hidden="true" />
            fora do caixa · regra §3.8
          </p>
          <h2 id="fora-caixa-heading" className="mt-2 text-headline-sm">
            Compromissos fora do caixa
          </h2>
          <p className="mt-3 max-w-2xl text-body-md text-text-secondary">
            Bloqueados/retidos, calotes assumidos, condicional do carro em garantia e
            recebível do Leandro. Estes valores ficam em painel próprio e{" "}
            <strong className="text-text-primary">
              nunca entram no saldo nem nos KPIs
            </strong>
            .
          </p>
        </div>
        <span className="chip whitespace-nowrap border-error/50 text-error">
          não entra no saldo
        </span>
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        {panel.groups.map((group) => (
          <article
            key={group.key}
            className="rounded-xl border border-border-subtle bg-surface-overlay p-4"
            aria-labelledby={`outside-${group.key}-heading`}
            data-outside-cash={group.key}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3
                id={`outside-${group.key}-heading`}
                className="text-body-md font-semibold text-text-primary"
              >
                {group.label}
              </h3>
              <span className="whitespace-nowrap text-body-sm font-semibold tabular-nums text-text-primary">
                {formatCentsRange(group.minCents, group.maxCents)}
              </span>
            </div>
            <p className="mt-1.5 text-body-sm text-text-secondary">{group.hint}</p>

            <ul className="mt-4 divide-y divide-border-subtle">
              {group.items.map((item) => (
                <li key={item.key} className="py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-body-md font-medium text-text-primary">
                      {item.label}
                    </p>
                    <span className="shrink-0 whitespace-nowrap text-body-sm font-semibold tabular-nums text-text-primary">
                      {formatCentsRange(item.amountMinCents, item.amountMaxCents)}
                    </span>
                  </div>
                  <p className="mt-1 text-body-sm text-text-secondary">{item.detail}</p>
                  <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 label-mono">
                    <span>
                      {item.source === "plano"
                        ? "fonte: plano §3.8"
                        : `fonte: bill ${item.billId}`}
                    </span>
                    {item.billStatus ? (
                      <span>status {statusLabel(item.billStatus)}</span>
                    ) : null}
                    {item.billDueOn ? (
                      <span>vence {formatIsoDate(item.billDueOn)}</span>
                    ) : null}
                  </p>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>

      <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2 border-t border-border-subtle pt-4">
        <p className="text-body-sm text-text-secondary">
          total fora do caixa (informativo){" "}
          <span className="font-semibold tabular-nums text-text-primary">
            {formatCentsRange(panel.minCents, panel.maxCents)}
          </span>
        </p>
      </div>

      <p className="mt-3 text-body-sm text-text-secondary">
        {panel.hasStaticItems
          ? "Itens marcados como plano §3.8 não têm bill equivalente no banco (ou o valor da bill diverge do total bloqueado): são os valores conhecidos do plano, painel estático até modelagem própria. "
          : ""}
        {panel.hasBillItems
          ? "Os demais itens são lidos das bills no banco (status retido, condicional, a renegociar e carro-atrasado). "
          : ""}
        Nenhum valor deste painel é somado ao saldo ou aos KPIs do dashboard e da
        previsão.
      </p>
    </section>
  );
}
