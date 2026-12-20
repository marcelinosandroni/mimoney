import "server-only";

import {
  mapUserProfileRow,
  type RawUserProfileRow,
} from "@/features/onboarding/domain/profile";
import { type ChatMessage, completeWithAi, resolveAiConfig } from "@/lib/ai/provider";
import { requireOwner } from "@/lib/auth/owner";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import {
  ASSISTANT_PERIOD_DAYS,
  type AssistantFacts,
  type AssistantInsight,
  type AssistantProfileFacts,
  buildAssistantFacts,
  type FactsAccountRow,
  type FactsBillRow,
  type FactsCategoryRow,
  type FactsTransactionRow,
} from "../domain/facts";
import { answerWithRules, buildInsights } from "../domain/insights";

/**
 * Assistant application layer.
 *
 * Every read goes through the Supabase COOKIE SESSION client (RLS as the
 * signed-in user) — never service_role. The prompt is built only from the
 * current user's profile and rows; nothing from another account can enter.
 */

export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export interface AssistantOverview {
  facts: AssistantFacts;
  insights: AssistantInsight[];
  aiConfigured: boolean;
}

const PROFILE_COLUMNS =
  "user_id, display_name, age, marital_status, household_size, income_contributors, monthly_income_cents, goals, notification_preference, onboarding_completed_at, onboarding_skipped_at";

/** Loads the signed-in user's facts + deterministic insights under RLS. */
export async function loadAssistantOverview(today?: string): Promise<AssistantOverview> {
  const owner = await requireOwner();
  const supabase = await createSupabaseServerClient();

  const [
    profileResult,
    accountsResult,
    categoriesResult,
    transactionsResult,
    billsResult,
  ] = await Promise.all([
    supabase
      .from("user_profiles")
      .select(PROFILE_COLUMNS)
      .eq("user_id", owner.id)
      .maybeSingle<RawUserProfileRow>(),
    supabase
      .from("accounts")
      .select("id, name, kind, usable, outside_balance, opening_cents")
      .order("name", { ascending: true })
      .returns<FactsAccountRow[]>(),
    supabase
      .from("categories")
      .select("id, name, direction")
      .order("name", { ascending: true })
      .returns<FactsCategoryRow[]>(),
    supabase
      .from("transactions")
      .select(
        "id, occurred_on, account_id, direction, amount_cents, category_id, description, is_refund, refund_of_id, transfer_id",
      )
      .order("occurred_on", { ascending: true })
      .returns<FactsTransactionRow[]>(),
    supabase
      .from("bills")
      .select(
        "id, kind, description, amount_min_cents, amount_max_cents, due_on, status, priority",
      )
      .eq("status", "aberto")
      .returns<FactsBillRow[]>(),
  ]);

  for (const [table, result] of [
    ["accounts", accountsResult],
    ["categories", categoriesResult],
    ["transactions", transactionsResult],
    ["bills", billsResult],
  ] as const) {
    if (result.error) {
      throw new Error(`assistant query failed on ${table}: ${result.error.message}`);
    }
  }

  const profile: AssistantProfileFacts | null = profileResult.data
    ? (() => {
        const mapped = mapUserProfileRow(profileResult.data);
        return {
          displayName: mapped.displayName || null,
          age: mapped.age,
          maritalStatus: mapped.maritalStatus,
          householdSize: mapped.householdSize,
          incomeContributors: mapped.incomeContributors,
          monthlyIncomeCents: mapped.monthlyIncomeCents,
          goals: mapped.goals,
          notificationPreference: mapped.notificationPreference,
        };
      })()
    : null;

  const facts = buildAssistantFacts({
    profile,
    accounts: accountsResult.data ?? [],
    categories: categoriesResult.data ?? [],
    transactions: transactionsResult.data ?? [],
    bills: billsResult.data ?? [],
    today: today ?? todayInSaoPaulo(),
    periodDays: ASSISTANT_PERIOD_DAYS,
  });

  return {
    facts,
    insights: buildInsights(facts),
    aiConfigured: resolveAiConfig(env) !== null,
  };
}

function buildPromptMessages(
  question: string,
  facts: AssistantFacts,
  insights: readonly AssistantInsight[],
): ChatMessage[] {
  const context = {
    as_of: facts.asOf,
    period: facts.period,
    profile: facts.profile,
    available_cents: facts.balance.availableCents,
    accounts: facts.balance.components,
    flow: facts.flow,
    top_categories: facts.categories.slice(0, 5),
    spending_spike: facts.spendingSpike,
    bills_due_next_7_days: facts.bills,
    overdue_bills: facts.overdueBillsCount,
    uncategorized_count: facts.uncategorizedCount,
    classification_suggestions: facts.classificationSuggestions,
    goal_plan: facts.goalPlan,
    insights: insights.map((insight) => ({ title: insight.title, body: insight.body })),
  };

  return [
    {
      role: "system",
      content:
        "Você é o assistente financeiro do MiMoney. Responda em português do Brasil, em no máximo 4 frases, usando SOMENTE os dados do usuário no JSON abaixo. Cite os valores em reais exatamente como estão (ex.: R$ 1.892,56 = 189256 centavos). Se faltar dado, diga o que registrar. Nunca invente números nem fale de outras contas.",
    },
    {
      role: "user",
      content: `Dados do usuário (JSON):\n${JSON.stringify(context)}\n\nPergunta: ${question}`,
    },
  ];
}

export interface AssistantAnswer {
  answer: string;
  source: "ai" | "fallback";
}

/**
 * Answers a question with the configured AI provider, or the deterministic
 * rules engine when no key is set (or the provider fails).
 */
export async function askAssistant(question: string): Promise<AssistantAnswer> {
  const overview = await loadAssistantOverview();
  const config = resolveAiConfig(env);
  if (config) {
    const aiAnswer = await completeWithAi(
      config,
      buildPromptMessages(question, overview.facts, overview.insights),
    );
    if (aiAnswer) {
      return { answer: aiAnswer, source: "ai" };
    }
  }
  return {
    answer: answerWithRules(question, overview.facts, overview.insights),
    source: "fallback",
  };
}
