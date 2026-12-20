import type { AssistantInsight } from "@/features/assistant/domain/facts";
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
export interface DashboardAssistant {
  displayName: string | null;
  insights: AssistantInsight[];
  availableCents: number;
}

export function DashboardView({
  snapshot,
  assistant,
}: {
  snapshot: DashboardSnapshot;
  assistant?: DashboardAssistant;
}) {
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

      {assistant ? (
        <section
          aria-labelledby="assistant-teaser-title"
          className="mt-8 rounded-xl border border-primary/30 bg-primary/5 px-5 py-4"
          data-testid="assistant-teaser"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="kicker">assistente</p>
              <h2
                id="assistant-teaser-title"
                className="mt-1 text-headline-md font-extrabold tracking-tight"
              >
                {assistant.displayName
                  ? `${assistant.displayName}, seu assistente já conhece seus números.`
                  : "Seu assistente já conhece seus números."}
              </h2>
            </div>
            <a href="/assistente" className="btn-primary tap-target px-4">
              Abrir assistente
            </a>
          </div>
          <ul className="mt-3 grid gap-2 md:grid-cols-3">
            {assistant.insights.map((insight) => (
              <li key={insight.id} className="text-body-sm text-text-secondary">
                <span className="font-semibold text-text-primary">{insight.title}:</span>{" "}
                {insight.body}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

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
