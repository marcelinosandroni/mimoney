import { GOAL_LABELS } from "@/features/onboarding/domain/profile";
import { formatCents, formatIsoDate } from "@/lib/format/currency";
import type { AssistantFacts, AssistantInsight } from "./facts";

/**
 * Deterministic insights + rule-based answers. Always grounded on the real
 * numbers in `AssistantFacts` — works with or without an AI key.
 */

export function buildInsights(facts: AssistantFacts): AssistantInsight[] {
  const insights: AssistantInsight[] = [];
  const hasData = facts.data.accounts > 0 || facts.data.transactions > 0;

  if (!hasData) {
    insights.push({
      id: "empty",
      tone: "info",
      title: "Comece registrando seus dados",
      body: "Ainda não há contas nem lançamentos nesta conta. Importe seus extratos ou adicione um lançamento para o assistente calcular seus números reais.",
    });
  } else {
    insights.push({
      id: "balance",
      tone: facts.balance.availableCents >= 0 ? "positive" : "warning",
      title: "Disponível hoje",
      body: `Você tem ${formatCents(facts.balance.availableCents)} disponíveis em ${facts.balance.components.length} conta(s) (saldo em ${formatIsoDate(facts.asOf)}).`,
    });

    const flowTone = facts.flow.netCents >= 0 ? "positive" : "warning";
    insights.push({
      id: "flow",
      tone: flowTone,
      title: "Fluxo dos últimos 30 dias",
      body: `Entrou ${formatCents(facts.flow.entriesCents)}, saiu ${formatCents(facts.flow.exitsCents)} — sobrou ${formatCents(facts.flow.netCents)} em ${facts.flow.consideredCount} lançamentos considerados.`,
    });

    if (facts.topCategory) {
      const sharePct = Math.round(facts.topCategory.share * 100);
      insights.push({
        id: "top-category",
        tone: facts.topCategory.share >= 0.4 ? "warning" : "info",
        title: "Maior gasto do período",
        body: `${facts.topCategory.name} concentra ${formatCents(facts.topCategory.cents)} (${sharePct}% das saídas).`,
      });
    }

    if (facts.spendingSpike) {
      insights.push({
        id: "spending-spike",
        tone: "warning",
        title: "Gastos fora do padrão",
        body: `Na última semana você gastou ${formatCents(facts.spendingSpike.latestWeekCents)} — ${facts.spendingSpike.ratio.toFixed(1)}x a média semanal anterior (${formatCents(facts.spendingSpike.averageWeekCents)}).`,
      });
    }
  }

  if (facts.overdueBillsCount > 0) {
    insights.push({
      id: "bills-overdue",
      tone: "warning",
      title: "Contas vencidas",
      body: `Você tem ${facts.overdueBillsCount} conta(s) em aberto com vencimento já passado. Regularize para não acumular juros.`,
    });
  } else if (facts.bills.length > 0) {
    const total = facts.bills.reduce((sum, bill) => sum + bill.amountCents, 0);
    const next = facts.bills[0];
    insights.push({
      id: "bills-week",
      tone: "info",
      title: "Contas vencendo esta semana",
      body: `${facts.bills.length} conta(s) somando ${formatCents(total)} até 7 dias. Próxima: ${next?.description ?? "—"} em ${next ? formatIsoDate(next.dueOn) : "—"}.`,
    });
  }

  if (facts.uncategorizedCount > 0) {
    insights.push({
      id: "uncategorized",
      tone: "info",
      title: "Lançamentos sem categoria",
      body: `${facts.uncategorizedCount} saída(s) do período estão sem categoria — o assistente sugeriu categoria para ${facts.classificationSuggestions.length} delas.`,
    });
  }

  if (facts.profile && facts.goalPlan.targetCents > 0) {
    const goalLabels = facts.goalPlan.goals.map((goal) => GOAL_LABELS[goal]).join(", ");
    insights.push({
      id: "goal-plan",
      tone: "info",
      title: `Plano para ${goalLabels || "seus objetivos"}`,
      body: `Separar ${facts.goalPlan.targetPercent}% da sua base mensal (${formatCents(facts.goalPlan.monthlyBasisCents)}) significa guardar ${formatCents(facts.goalPlan.targetCents)} por mês.`,
    });
  }

  return insights;
}

function includesAny(question: string, words: readonly string[]): boolean {
  return words.some((word) => question.includes(word));
}

/**
 * Rule-based assistant answer (fallback when no AI provider is configured).
 * Keyword intents → answer built from the user's real facts; default = overview.
 */
export function answerWithRules(
  question: string,
  facts: AssistantFacts,
  insights: readonly AssistantInsight[],
): string {
  const q = question
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const name = facts.profile?.displayName?.trim();
  const greeting = name ? `${name}, ` : "";
  const hasData = facts.data.accounts > 0 || facts.data.transactions > 0;

  if (!hasData && !includesAny(q, ["objetivo", "meta", "perfil"])) {
    return `${greeting}sua conta ainda não tem lançamentos. Registre ou importe suas transações e eu passo a responder com seus números reais. Objetivos atuais: ${facts.goalPlan.goals.length > 0 ? facts.goalPlan.goals.map((goal) => GOAL_LABELS[goal]).join(", ") : "nenhum definido no onboarding"}.`;
  }

  if (includesAny(q, ["saldo", "disponivel", "quanto tenho", "quanto eu tenho"])) {
    const parts = facts.balance.components
      .map((component) => `${component.name}: ${formatCents(component.balanceCents)}`)
      .join(" · ");
    return `${greeting}seu disponível em ${formatIsoDate(facts.asOf)} é ${formatCents(facts.balance.availableCents)}${parts ? ` (${parts})` : ""}.`;
  }

  if (
    includesAny(q, [
      "gasto",
      "gastei",
      "saida",
      "saidas",
      "onde estou gastando",
      "categoria",
    ])
  ) {
    if (facts.categories.length === 0) {
      return `${greeting}não encontrei saídas nos últimos 30 dias.`;
    }
    const ranking = facts.categories
      .slice(0, 4)
      .map(
        (category) =>
          `${category.name} ${formatCents(category.cents)} (${Math.round(category.share * 100)}%)`,
      )
      .join("; ");
    const spike = facts.spendingSpike
      ? ` Atenção: a última semana ficou ${facts.spendingSpike.ratio.toFixed(1)}x acima da média semanal.`
      : "";
    return `${greeting}nos últimos 30 dias saiu ${formatCents(facts.flow.exitsCents)}. Maiores categorias: ${ranking}.${spike}`;
  }

  if (
    includesAny(q, ["conta", "venc", "boleto", "pagar", "pagar"]) &&
    includesAny(q, ["venc", "semana", "atras", "aberta", "pagar", "boleto"])
  ) {
    if (facts.bills.length === 0) {
      return `${greeting}nenhuma conta em aberto vencendo nos próximos 7 dias.`;
    }
    const list = facts.bills
      .map(
        (bill) =>
          `${bill.description} — ${formatCents(bill.amountCents)} em ${formatIsoDate(bill.dueOn)}`,
      )
      .join("; ");
    const overdue =
      facts.overdueBillsCount > 0 ? ` (${facts.overdueBillsCount} vencida(s))` : "";
    return `${greeting}contas em aberto: ${list}${overdue}.`;
  }

  if (
    includesAny(q, [
      "economia",
      "economizar",
      "poupar",
      "poupar",
      "meta",
      "objetivo",
      "plano",
      "investir",
    ])
  ) {
    const goals =
      facts.goalPlan.goals.map((goal) => GOAL_LABELS[goal]).join(", ") ||
      "organização financeira";
    const basis =
      facts.goalPlan.monthlyBasisCents > 0
        ? `Com base mensal de ${formatCents(facts.goalPlan.monthlyBasisCents)}, `
        : "";
    return `${greeting}${basis}para ${goals} o plano é separar ${facts.goalPlan.targetPercent}% (${formatCents(facts.goalPlan.targetCents)} por mês). Sobra real dos últimos 30 dias: ${formatCents(facts.flow.netCents)}.`;
  }

  if (includesAny(q, ["renda", "salario", "entrada", "entrou", "recebo"])) {
    const contributors = facts.profile?.incomeContributors
      ? `Contribuintes: ${facts.profile.incomeContributors}. `
      : "";
    const monthly = facts.profile?.monthlyIncomeCents
      ? `Renda mensal informada: ${formatCents(facts.profile.monthlyIncomeCents)}. `
      : "";
    return `${greeting}${contributors}${monthly}Entradas dos últimos 30 dias: ${formatCents(facts.flow.entriesCents)}.`;
  }

  if (includesAny(q, ["padrao", "alerta", "alerta", "atenção", "atencao", "risco"])) {
    const warnings = insights.filter((insight) => insight.tone === "warning");
    if (warnings.length === 0) {
      return `${greeting}nenhum alerta agora. Disponível: ${formatCents(facts.balance.availableCents)}; sobra dos últimos 30 dias: ${formatCents(facts.flow.netCents)}.`;
    }
    return `${greeting}${warnings.map((warning) => `${warning.title}: ${warning.body}`).join(" ")}`;
  }

  const overview = insights
    .slice(0, 3)
    .map((insight) => `${insight.title}: ${insight.body}`)
    .join(" ");
  return `${greeting}aqui está o resumo da sua vida financeira. ${overview}`;
}
