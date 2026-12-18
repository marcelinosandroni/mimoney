import { formatCents } from "@/lib/format/currency";
import { Badge } from "@/shared/ui";

/**
 * Card loads live in their own row: VA and POD are not cash. The POD's current
 * R$ 26,81 is deliberately absent from the available balance, and no VR row
 * exists (VR no longer receives a load — plan §3.6).
 */
export function CardsRow({ cartoes }: { cartoes: { va: number; pod: number } }) {
  const totalCartoes = cartoes.va + cartoes.pod;
  return (
    <section className="card" aria-labelledby="cards-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <p className="label-mono">cartões · linha própria</p>
          <h2 id="cards-heading" className="mt-2 text-headline-sm">
            VA e POD não são dinheiro
          </h2>
        </div>
        <span className="label-mono">carga em 31/12</span>
      </div>

      <ul className="mt-5 divide-y divide-border-subtle">
        <li className="flex flex-wrap items-center justify-between gap-3 py-4">
          <div className="min-w-0">
            <p className="text-body-md text-text-primary">VA · cartão 5011</p>
            <p className="mt-1 text-body-sm text-text-secondary">
              Mercado de Acopiara (comida)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline">VA</Badge>
            <span className="whitespace-nowrap text-body-sm font-semibold tabular-nums text-primary">
              {formatCents(cartoes.va)}
            </span>
          </div>
        </li>
        <li className="flex flex-wrap items-center justify-between gap-3 py-4">
          <div className="min-w-0">
            <p className="text-body-md text-text-primary">POD · cartão 7059</p>
            <p className="mt-1 text-body-sm text-text-secondary">
              Farmácia, clínicas/saúde e compras na internet
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline">POD</Badge>
            <span className="whitespace-nowrap text-body-sm font-semibold tabular-nums text-primary">
              {formatCents(cartoes.pod)}
            </span>
          </div>
        </li>
      </ul>

      <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-border-prominent pt-4">
        <span className="label-mono">total dos cartões</span>
        <span className="text-body-sm font-semibold tabular-nums text-text-primary">
          {formatCents(totalCartoes)}
        </span>
      </div>

      <p className="mt-5 text-body-sm text-text-secondary">
        Cartões não são caixa: ficam fora do dinheiro disponível e do saldo acumulado. O
        saldo atual do POD (R$ 26,81) também fica fora do disponível por decisão do
        titular.
      </p>
    </section>
  );
}
