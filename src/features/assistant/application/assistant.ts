import "server-only";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import {
  mapUserProfileRow,
  type RawUserProfileRow,
} from "@/features/onboarding/domain/profile";
import {
  type AiChatMessage,
  type AiConfig,
  type AiProviderId,
  chatWithAi,
  completeWithAi,
  type EffectiveAiConfig,
  resolveEffectiveAiConfig,
  sessionIdForUser,
} from "@/lib/ai/provider";
import { requireOwner } from "@/lib/auth/owner";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { type AssistantAction, runAssistantAgent } from "../domain/agent";
import {
  buildFactsContext,
  buildInsightsMessages,
  parseAiInsights,
  toAssistantInsights,
} from "../domain/ai-insights";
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
import {
  ASSISTANT_TOOL_SPECS,
  buildAssistantSystemPrompt,
  parseToolCallArguments,
} from "../domain/tools";
import { createAssistantToolExecutor } from "./tool-executor";

/**
 * Assistant application layer.
 *
 * Every read goes through the Supabase COOKIE SESSION client (RLS as the
 * signed-in user) — never service_role. The prompt is built only from the
 * current user's profile and rows; nothing from another account can enter.
 *
 * AI provider resolution: the signed-in user's row in `user_ai_settings`
 * (if it has an API key) wins over the deployment env provider
 * (OPENCODE_GO_API_KEY / AI_API_KEY); with neither, everything falls back to
 * the deterministic rules engine.
 */

export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export type InsightsSource = "ai" | "rules";

export interface AssistantOverview {
  facts: AssistantFacts;
  insights: AssistantInsight[];
  insightsSource: InsightsSource;
  aiConfigured: boolean;
  aiProvider: AiProviderId | null;
  aiModel: string | null;
  aiSource: "user" | "env" | "none";
}

const PROFILE_COLUMNS =
  "user_id, display_name, age, marital_status, household_size, income_contributors, monthly_income_cents, goals, notification_preference, onboarding_completed_at, onboarding_skipped_at";

interface RawUserAiSettingsRow {
  provider: string | null;
  model: string | null;
  base_url: string | null;
  api_key: string | null;
}

interface FactsAndConfig {
  ownerId: string;
  facts: AssistantFacts;
  effective: EffectiveAiConfig;
}

async function loadFactsAndConfig(today?: string): Promise<FactsAndConfig> {
  const owner = await requireOwner();
  const supabase = await createSupabaseServerClient();

  const [
    profileResult,
    accountsResult,
    categoriesResult,
    transactionsResult,
    billsResult,
    aiSettingsResult,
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
    // Optional per-user override. A failure here (e.g. migration not applied
    // yet) must not break the assistant: fall back to the env provider.
    supabase
      .from("user_ai_settings")
      .select("provider, model, base_url, api_key")
      .eq("user_id", owner.id)
      .maybeSingle<RawUserAiSettingsRow>(),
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

  if (aiSettingsResult.error) {
    console.error(
      "[assistant] user_ai_settings read failed:",
      aiSettingsResult.error.code ?? aiSettingsResult.error.message,
    );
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

  const settings = aiSettingsResult.data;
  const effective = resolveEffectiveAiConfig(
    settings
      ? {
          provider: settings.provider,
          model: settings.model,
          baseUrl: settings.base_url,
          apiKey: settings.api_key,
        }
      : null,
    env,
  );

  return { ownerId: owner.id, facts, effective };
}

interface InsightsCacheEntry {
  expiresAt: number;
  insights: AssistantInsight[];
  source: InsightsSource;
}

const INSIGHTS_CACHE_TTL_MS = 10 * 60 * 1000;
const INSIGHTS_CACHE_FAILURE_TTL_MS = 2 * 60 * 1000;
const INSIGHTS_CACHE_MAX_ENTRIES = 200;
const insightsCache = new Map<string, InsightsCacheEntry>();

function insightsCacheKey(
  ownerId: string,
  config: AiConfig,
  facts: AssistantFacts,
): string {
  const factsHash = createHash("sha256")
    .update(JSON.stringify(facts))
    .digest("hex")
    .slice(0, 24);
  return `${ownerId}:${config.provider}:${config.model}:${factsHash}`;
}

function readInsightsCache(key: string): InsightsCacheEntry | null {
  const entry = insightsCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    insightsCache.delete(key);
    return null;
  }
  return entry;
}

function writeInsightsCache(key: string, entry: InsightsCacheEntry): void {
  if (insightsCache.size >= INSIGHTS_CACHE_MAX_ENTRIES) {
    const oldest = insightsCache.keys().next();
    if (!oldest.done) insightsCache.delete(oldest.value);
  }
  insightsCache.set(key, entry);
}

async function resolveInsights(
  ownerId: string,
  facts: AssistantFacts,
  config: AiConfig | null,
): Promise<{ insights: AssistantInsight[]; source: InsightsSource }> {
  const rulesInsights = buildInsights(facts);
  const hasData = facts.data.accounts > 0 || facts.data.transactions > 0;
  if (!config || !hasData) {
    return { insights: rulesInsights, source: "rules" };
  }

  const key = insightsCacheKey(ownerId, config, facts);
  const cached = readInsightsCache(key);
  if (cached) return { insights: cached.insights, source: cached.source };

  const raw = await completeWithAi(config, buildInsightsMessages(facts), {
    sessionId: sessionIdForUser(ownerId),
    maxTokens: 1400,
    json: true,
  });
  const drafts = parseAiInsights(raw);
  if (!drafts) {
    if (raw) console.error("[assistant] AI insights payload was not valid JSON");
    const fallback = { insights: rulesInsights, source: "rules" as const };
    writeInsightsCache(key, {
      expiresAt: Date.now() + INSIGHTS_CACHE_FAILURE_TTL_MS,
      ...fallback,
    });
    return fallback;
  }

  const result = { insights: toAssistantInsights(drafts), source: "ai" as const };
  writeInsightsCache(key, {
    expiresAt: Date.now() + INSIGHTS_CACHE_TTL_MS,
    ...result,
  });
  return result;
}

/**
 * Loads the signed-in user's live facts, resolves AI-generated insights
 * (cached per user + data snapshot) and falls back to deterministic insights
 * whenever no provider is configured, there is no data, or the model fails.
 */
export async function loadAssistantOverview(today?: string): Promise<AssistantOverview> {
  const { ownerId, facts, effective } = await loadFactsAndConfig(today);
  const { insights, source } = await resolveInsights(ownerId, facts, effective.config);

  return {
    facts,
    insights,
    insightsSource: source,
    aiConfigured: effective.config !== null,
    aiProvider: effective.config?.provider ?? null,
    aiModel: effective.config?.model ?? null,
    aiSource: effective.source,
  };
}

export interface AssistantAnswer {
  answer: string;
  source: "ai" | "fallback";
  /** Tool calls executed during this turn (writes persist immediately). */
  actions?: AssistantAction[];
}

interface CatalogAccountRow {
  id: string;
  name: string;
  kind: string;
  is_active: boolean;
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number;
}

interface CatalogCategoryRow {
  id: string;
  name: string;
  direction: "in" | "out";
  is_active: boolean;
}

const WRITE_REVALIDATE_PATHS = [
  "/",
  "/lancamentos",
  "/contas",
  "/assistente",
  "/previsao",
];

function revalidateAfterWrites(): void {
  for (const path of WRITE_REVALIDATE_PATHS) {
    try {
      revalidatePath(path);
    } catch {
      // Cache invalidation is best-effort; the write already persisted.
    }
  }
}

function summarizeActions(actions: readonly AssistantAction[]): string {
  const ok = actions.filter((action) => action.ok);
  const failed = actions.filter((action) => !action.ok);
  const okText = ok.map((action) => action.summary).join(" ");
  const failedText = failed.length
    ? ` Não consegui: ${failed.map((action) => action.summary).join("; ")}.`
    : "";
  if (ok.length > 0) return `Feito: ${okText}${failedText}`;
  return `Não foi possível concluir o pedido: ${failed.map((action) => action.summary).join("; ")}.`;
}

/**
 * Answers a question or executes a financial request with the configured AI
 * provider using function/tool calling (create/edit/delete accounts,
 * transactions, categories, bills and budgets via RLS session client). Falls
 * back to the deterministic rules engine only when no provider is configured
 * or the provider fails without executing any tool.
 */
export async function askAssistant(question: string): Promise<AssistantAnswer> {
  const { ownerId, facts, effective } = await loadFactsAndConfig();
  const rulesInsights = buildInsights(facts);
  const today = todayInSaoPaulo();

  if (effective.config) {
    const config = effective.config;
    const supabase = await createSupabaseServerClient();
    const [accountsCatalog, categoriesCatalog] = await Promise.all([
      supabase
        .from("accounts")
        .select("id, name, kind, is_active, usable, outside_balance, opening_cents")
        .eq("owner_id", ownerId)
        .order("name", { ascending: true })
        .returns<CatalogAccountRow[]>(),
      supabase
        .from("categories")
        .select("id, name, direction, is_active")
        .eq("owner_id", ownerId)
        .order("name", { ascending: true })
        .returns<CatalogCategoryRow[]>(),
    ]);

    const context = {
      today,
      ...buildFactsContext(facts, rulesInsights),
      accounts_catalog: accountsCatalog.data ?? [],
      categories_catalog: categoriesCatalog.data ?? [],
    };
    const messages: AiChatMessage[] = [
      { role: "system", content: buildAssistantSystemPrompt(today) },
      {
        role: "user",
        content: `Dados do usuário (JSON):\n${JSON.stringify(context)}\n\nPedido do usuário: ${question}`,
      },
    ];

    const executor = createAssistantToolExecutor({ supabase, ownerId, today });
    const result = await runAssistantAgent({
      messages,
      tools: ASSISTANT_TOOL_SPECS,
      maxSteps: 5,
      callModel: (conversation) =>
        chatWithAi(config, conversation, {
          sessionId: sessionIdForUser(ownerId),
          maxTokens: 1200,
          tools: ASSISTANT_TOOL_SPECS,
        }),
      parseArguments: (name, rawArguments) => {
        const parsed = parseToolCallArguments(name, rawArguments);
        return parsed.ok
          ? { ok: true, args: parsed.args }
          : { ok: false, error: parsed.error };
      },
      executeTool: (name, args) => executor(name, args),
    });

    const wroteSomething = result.actions.some(
      (action) => action.ok && !action.tool.startsWith("list_"),
    );
    if (wroteSomething) revalidateAfterWrites();

    if (result.answer) {
      return { answer: result.answer, source: "ai", actions: result.actions };
    }
    if (result.actions.length > 0) {
      return {
        answer: summarizeActions(result.actions),
        source: "ai",
        actions: result.actions,
      };
    }
    console.error(
      "[assistant] AI tool loop failed without actions; using rules fallback",
    );
  }

  return {
    answer: answerWithRules(question, facts, rulesInsights),
    source: "fallback",
  };
}
