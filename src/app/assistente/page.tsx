import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { loadAssistantOverview } from "@/features/assistant/application/assistant";
import { buildAssistantFocusPlan } from "@/features/assistant/focus";
import { AssistantChat } from "@/features/assistant/ui/assistant-chat";
import { FocusPanel } from "@/features/focus/ui/focus-panel";
import {
  GOAL_LABELS,
  MARITAL_STATUS_LABELS,
  NOTIFICATION_LABELS,
} from "@/features/onboarding/domain/profile";
import { requireOwner } from "@/lib/auth/owner";
import {
  formatCategoryLabel,
  formatCents,
  formatPeriodLabel,
  formatShare,
} from "@/lib/format/currency";
import { cumulativeSeries } from "@/shared/lib/chart-geometry";
import { Donut, Sparkline } from "@/shared/ui";

export const metadata: Metadata = {
  title: "Assistente",
  description: "Assistente financeiro do MiMoney — usa apenas os seus dados reais.",
};

export const maxDuration = 60;

/** `/assistente` — insights + chat, all built from the signed-in user's rows (RLS). */
export default function AssistantPage() {
  return (
    <div className="min-h-screen">
      <AppHeader current="/assistente" />
      <Suspense fallback={<AssistantFallback />}>
        <AssistantContent />
      </Suspense>
    </div>
  );
}

function AssistantFallback() {
  return (
    <main className="container-grid py-12 lg:py-20" aria-busy="true">
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-5 h-10 w-72 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-8 h-64 w-full animate-pulse rounded-xl bg-surface-raised" />
    </main>
  );
}

function aiProviderLabel(provider: string | null): string {
  return provider === "opencode-go" ? "OpenCode Go" : "OpenAI-compatível";
}

const TONE_CLASSES: Record<string, string> = {
  positive: "border-primary/40 bg-primary/10",
  warning: "border-warning/40 bg-warning/10",
  info: "border-border-subtle bg-surface-raised",
};

async function AssistantContent() {
  await requireOwner();
  const { facts, insights, insightsSource, aiConfigured, aiProvider, aiModel } =
    await loadAssistantOverview();
  const profile = facts.profile;
  const goalLabels = (profile?.goals ?? []).map((goal) => GOAL_LABELS[goal]).join(" · ");
  const focusPlan = buildAssistantFocusPlan(facts);
  const categorySlices = facts.categories.map((category) => ({
    key: category.categoryId ?? "__sem_categoria__",
    label: formatCategoryLabel(category.name),
    value: category.cents,
    share: category.share,
  }));
  const categoriesTotalCents = facts.categories.reduce(
    (sum, category) => sum + category.cents,
    0,
  );
  const donutLabel =
    categorySlices.length > 0
      ? `Donut de saídas por categoria: ${categorySlices
          .map((slice) => `${slice.label} ${formatShare(slice.share)}`)
          .join(", ")}`
      : "Donut de saídas por categoria: sem saídas no período";

  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="kicker">
        <span className="status-dot" aria-hidden="true" />
        assistente ·{" "}
        {aiConfigured
          ? `IA conectada · ${aiProviderLabel(aiProvider)}${aiModel ? ` (${aiModel})` : ""}`
          : "modo regras (sem chave de IA)"}
      </p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        {profile?.displayName
          ? `Olá, ${profile.displayName}.`
          : "Seu assistente financeiro"}
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
        Tudo aqui é calculado só com os seus dados — perfil do onboarding, contas,
        lançamentos, categorias e contas a pagar. Nenhuma outra conta vê este perfil ou
        estes números.
      </p>

      {profile ? (
        <fieldset className="mt-6 flex flex-wrap gap-2 border-0 p-0 m-0">
          <legend className="sr-only">Perfil do onboarding</legend>
          {profile.maritalStatus ? (
            <span className="chip px-3">
              {MARITAL_STATUS_LABELS[profile.maritalStatus]}
            </span>
          ) : null}
          {profile.householdSize ? (
            <span className="chip px-3">{profile.householdSize} pessoa(s) na casa</span>
          ) : null}
          {profile.monthlyIncomeCents !== null ? (
            <span className="chip px-3 tabular-nums">
              Renda aprox. {formatCents(profile.monthlyIncomeCents)}
            </span>
          ) : null}
          {goalLabels ? <span className="chip px-3">Objetivos: {goalLabels}</span> : null}
          {profile.notificationPreference ? (
            <span className="chip px-3">
              Avisos: {NOTIFICATION_LABELS[profile.notificationPreference]}
            </span>
          ) : null}
        </fieldset>
      ) : (
        <p className="mt-6 text-body-sm text-text-secondary">
          Sem perfil ainda — preencha o onboarding ou edite em{" "}
          <a href="/config" className="underline">
            Config
          </a>
          .
        </p>
      )}

      <FocusPanel
        plan={focusPlan}
        periodLabel={`últimos 30 dias · ${formatPeriodLabel(facts.period.from, facts.period.to)}`}
        testId="assistant-focus"
      />

      <div className="mt-10 grid gap-6 lg:grid-cols-5">
        <div className="flex flex-col gap-4 lg:col-span-3">
          <section
            aria-labelledby="assistant-insights-title"
            className="flex flex-col gap-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="assistant-insights-title"
                className="text-headline-md font-extrabold tracking-tight"
              >
                Insights de agora
              </h2>
              <span className="label-mono" data-testid="assistant-insights-source">
                {insightsSource === "ai" ? "gerados por IA" : "por regras"}
              </span>
            </div>
            <ul className="flex flex-col gap-3" data-testid="assistant-insights">
              {insights.map((insight) => (
                <li
                  key={insight.id}
                  className={`rounded-xl border px-4 py-3 ${TONE_CLASSES[insight.tone] ?? TONE_CLASSES.info}`}
                >
                  <p className="text-body font-semibold text-text-primary">
                    {insight.title}
                  </p>
                  <p className="mt-1 text-body-sm text-text-secondary">{insight.body}</p>
                </li>
              ))}
            </ul>
          </section>

          <section
            className="card"
            aria-labelledby="assistant-charts-title"
            data-testid="assistant-charts"
          >
            <p className="label-mono">seu mês em gráficos</p>
            <h2 id="assistant-charts-title" className="mt-2 text-headline-sm">
              Sobra acumulada e categorias
            </h2>

            <div className="mt-4 rounded-lg border border-border-subtle bg-surface-overlay/40 px-4 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="label-mono">sobra acumulada dia a dia</p>
                <span className="text-body-md font-bold tabular-nums text-text-primary">
                  {formatCents(facts.flow.netCents)}
                </span>
              </div>
              <Sparkline
                values={cumulativeSeries(facts.daily.map((point) => point.netCents))}
                label={`Sobra acumulada nos últimos 30 dias: termina em ${formatCents(facts.flow.netCents)}`}
                tone="secondary"
                height={44}
                className="mt-2"
              />
              <p className="mt-2 text-body-sm text-text-secondary">
                Entraram {formatCents(facts.flow.entriesCents)} · saíram{" "}
                {formatCents(facts.flow.exitsCents)} em {facts.flow.consideredCount}{" "}
                lançamentos.
              </p>
            </div>

            {categorySlices.length > 0 ? (
              <div className="mt-5 flex flex-col items-center gap-5 sm:flex-row sm:items-center">
                <Donut
                  slices={categorySlices}
                  centerValue={formatCents(categoriesTotalCents)}
                  centerLabel="saídas"
                  ariaLabel={donutLabel}
                  className="w-36"
                />
                <ul className="flex w-full min-w-0 flex-1 flex-col justify-center gap-3">
                  {facts.categories.slice(0, 5).map((category) => {
                    const width = `${Math.max(2, Math.min(100, category.share * 100))}%`;
                    return (
                      <li key={category.categoryId ?? "__sem_categoria__"}>
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="truncate text-body-sm text-text-primary">
                            {formatCategoryLabel(category.name)}
                          </span>
                          <span className="shrink-0 whitespace-nowrap text-body-sm tabular-nums text-text-secondary">
                            {formatCents(category.cents)}{" "}
                            <span className="label-mono">
                              {formatShare(category.share)}
                            </span>
                          </span>
                        </div>
                        <div className="mt-1.5 h-2 w-full overflow-hidden rounded bg-surface-container-high">
                          <div
                            className="h-full rounded bg-primary"
                            style={{ width }}
                            aria-hidden="true"
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <p className="mt-4 text-body-sm text-text-secondary">
                Sem saídas no período para mostrar por categoria.
              </p>
            )}
          </section>

          <section className="card" aria-labelledby="assistant-suggestions-title">
            <h2
              id="assistant-suggestions-title"
              className="text-headline-md font-extrabold tracking-tight"
            >
              Classificação automática sugerida
            </h2>
            {facts.classificationSuggestions.length > 0 ? (
              <ul className="mt-4 flex flex-col gap-2 text-body-sm">
                {facts.classificationSuggestions.map((suggestion) => (
                  <li
                    key={suggestion.transactionId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle px-3 py-2"
                  >
                    <span className="text-text-primary">
                      {suggestion.description}{" "}
                      <span className="text-text-tertiary">
                        ({suggestion.occurredOn})
                      </span>
                    </span>
                    <span className="label-mono">
                      {formatCents(suggestion.amountCents)} → {suggestion.categoryName}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-body-sm text-text-secondary">
                Nenhuma saída sem categoria precisando de sugestão agora.
              </p>
            )}
          </section>
        </div>

        <div className="lg:col-span-2">
          <AssistantChat />
        </div>
      </div>
    </main>
  );
}
