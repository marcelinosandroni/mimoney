import {
  formatCents,
  formatIsoDateShort,
  formatPeriodLabel,
} from "@/lib/format/currency";
import { KpiCard } from "@/shared/ui";
import type { DashboardSnapshot } from "../snapshot";
import { BillsList } from "./bills-list";
import { CategoryBars } from "./category-bars";
import { DailyChart } from "./daily-chart";

/**
 * The dashboard view — 100% server-rendered. Every number arrives from
 * `buildDashboardSnapshot`, which delegates to `lib/domain/*`; this component
 * only formats and lays out.
 */
export function DashboardView({ snapshot }: { snapshot: DashboardSnapshot }) {
  const { kpis, period, daily, categories, bills } = snapshot;
  const periodLabel = formatPeriodLabel(period.from, period.to);

  const components = [...kpis.balanceComponents].sort(
    (a, b) => b.balanceCents - a.balanceCents,
  );
  const availableSub =
    components.length > 0
      ? `${components.map((component) => `${component.name} ${formatCents(component.balanceCents)}`).join(" + ")} em ${formatIsoDateShort(kpis.asOf)}`
      : `Nenhuma conta disponível com saldo em ${formatIsoDateShort(kpis.asOf)}`;

  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="kicker">
        <span className="status-dot" aria-hidden="true" />
        dashboard · {periodLabel}
      </p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        Seu realizado em números
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
        KPIs, série diária e categorias calculados pela mesma camada de domínio que o app
        e o MCP usam. Estornos entram líquidos; transferências internas ficam fora.
      </p>

      <div className="mt-10 grid gap-6 md:grid-cols-2">
        <KpiCard
          label="disponível"
          value={formatCents(kpis.availableCents)}
          sub={availableSub}
        />
        <KpiCard
          label="entrou"
          value={formatCents(kpis.entriesCents)}
          sub={`Entradas entre ${formatPeriodLabel(period.from, period.to)}`}
        />
        <KpiCard
          label="saiu"
          value={formatCents(kpis.exitsCents)}
          sub="Saídas líquidas de estornos, sem transferências"
        />
        <KpiCard
          label="sobrou"
          value={formatCents(kpis.netCents)}
          sub={`${kpis.consideredCount} lançamentos considerados de ${kpis.grossCount} linhas no período`}
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <DailyChart points={daily} />
        </div>
        <div className="lg:col-span-2">
          <CategoryBars categories={categories} />
        </div>
      </div>

      <div className="mt-6">
        <BillsList bills={bills} />
      </div>
    </main>
  );
}
