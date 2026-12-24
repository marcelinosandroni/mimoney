import type { AssistantInsight } from "@/features/assistant/domain/facts";
import { FocusPanel } from "@/features/focus/ui/focus-panel";
import {
  formatCents,
  formatIsoDateShort,
  formatPeriodLabel,
} from "@/lib/format/currency";
import { cumulativeSeries } from "@/shared/lib/chart-geometry";
import { cn, KpiCard, Sparkline } from "@/shared/ui";
import { buildDashboardFocusPlan, type DashboardAssistantFocus } from "../focus";
import type { DashboardSnapshot } from "../snapshot";
import { BillsList } from "./bills-list";
import { CategoryBars } from "./category-bars";
import { DailyChart } from "./daily-chart";

/**
 * The dashboard view — 100% server-rendered. Every number arrives from
 * `buildDashboardSnapshot`, which delegates to `lib/domain/*`; this component
 * only formats and lays out. Hierarchy is ADHD-first: one focus band (progress
 * + single 2-minute step + micro-wins), then the assistant teaser, KPIs with
 * sparklines, then the detailed charts.
 */
export interface DashboardAssistant {
  displayName: string | null;
  insights: AssistantInsight[];
  availableCents: number;
  focus?: DashboardAssistantFocus;
}

const MIX_COLORS = ["bg-primary", "bg-secondary", "bg-tertiary"] as const;

/** Stacked bar of the accounts that sum to `disponível` (token colours only). */
function BalanceMix({
  components,
}: {
  components: DashboardSnapshot["kpis"]["balanceComponents"];
}) {
  const positive = components.filter((component) => component.balanceCents > 0);
  const total = positive.reduce((sum, component) => sum + component.balanceCents, 0);
  if (total <= 0) return null;

  return (
    <div>
      <div
        className="flex h-2 w-full overflow-hidden rounded bg-surface-container-high"
        role="img"
        aria-label={`Composição do disponível: ${positive
          .map((component) => `${component.name} ${formatCents(component.balanceCents)}`)
          .join(", ")}`}
      >
        {positive.map((component, index) => (
          <span
            key={component.accountId}
            className={MIX_COLORS[index % MIX_COLORS.length]}
            style={{ width: `${(component.balanceCents / total) * 100}%` }}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {positive.map((component, index) => (
          <span
            key={component.accountId}
            className="flex items-center gap-1.5 text-body-sm text-text-secondary"
          >
            <span
              className={cn(
                "inline-block h-2 w-2 rounded-sm",
                MIX_COLORS[index % MIX_COLORS.length],
              )}
              aria-hidden="true"
            />
            {component.name}
          </span>
        ))}
      </div>
    </div>
  );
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
  const focusPlan = buildDashboardFocusPlan(snapshot, assistant?.focus ?? null);

  const components = [...kpis.balanceComponents].sort(
    (a, b) => b.balanceCents - a.balanceCents,
  );
  const availableSub =
    components.length > 0
      ? `${components.map((component) => `${component.name} ${formatCents(component.balanceCents)}`).join(" + ")} em ${formatIsoDateShort(kpis.asOf)}`
      : `Nenhuma conta disponível com saldo em ${formatIsoDateShort(kpis.asOf)}`;

  const entriesSeries = daily.map((point) => point.entriesCents);
  const exitsSeries = daily.map((point) => point.exitsCents);
  const cumulativeNetSeries = cumulativeSeries(
    daily.map((point) => point.entriesCents - point.exitsCents),
  );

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
        Progresso, próximo passo e gráficos calculados pela mesma camada de domínio que o
        app e o MCP usam.
      </p>

      <FocusPanel plan={focusPlan} periodLabel={`período ${periodLabel}`} />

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
          visual={<BalanceMix components={components} />}
        />
        <KpiCard
          label="entrou"
          value={formatCents(kpis.entriesCents)}
          sub={`Entradas entre ${formatPeriodLabel(period.from, period.to)}`}
          visual={
            <Sparkline
              values={entriesSeries}
              label={`Entradas por dia no período: somam ${formatCents(kpis.entriesCents)}`}
              tone="primary"
              height={36}
            />
          }
        />
        <KpiCard
          label="saiu"
          value={formatCents(kpis.exitsCents)}
          sub="Saídas líquidas de estornos, sem transferências"
          visual={
            <Sparkline
              values={exitsSeries}
              label={`Saídas por dia no período: somam ${formatCents(kpis.exitsCents)}`}
              tone="error"
              height={36}
            />
          }
        />
        <KpiCard
          label="sobrou"
          value={formatCents(kpis.netCents)}
          sub={`${kpis.consideredCount} lançamentos considerados de ${kpis.grossCount} linhas no período`}
          visual={
            <Sparkline
              values={cumulativeNetSeries}
              label={`Sobra acumulada no período: termina em ${formatCents(kpis.netCents)}`}
              tone="secondary"
              height={36}
            />
          }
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
