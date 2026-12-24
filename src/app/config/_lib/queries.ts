import "server-only";

import {
  mapUserProfileRow,
  type RawUserProfileRow,
  type UserProfile,
} from "@/features/onboarding/domain/profile";
import {
  type AiProviderId,
  modelForProvider,
  normalizeAiProvider,
  resolveAiConfig,
} from "@/lib/ai/provider";
import { listRecentAudit, type McpAuditRow } from "@/lib/mcp/audit-read";
import {
  createSupabaseTokenStore,
  listTokens,
  type McpTokenRow,
} from "@/lib/mcp/token-service";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface ConfigAccount {
  id: string;
  name: string;
  kind: string;
  institution: string | null;
  cardMask: string | null;
  usable: boolean;
  outsideBalance: boolean;
  isActive: boolean;
  note: string | null;
}

export interface ConfigCategory {
  id: string;
  name: string;
  direction: "in" | "out";
  isActive: boolean;
}

export interface ConfigAiStatus {
  /** Per-user override row (never includes the API key itself). */
  user: {
    provider: AiProviderId;
    model: string;
    baseUrl: string | null;
  } | null;
  env: { provider: AiProviderId; model: string } | null;
  active: { provider: AiProviderId; model: string; source: "user" | "env" } | null;
}

export interface ConfigData {
  profile: UserProfile | null;
  profileError: boolean;
  accounts: ConfigAccount[];
  accountsError: boolean;
  categories: ConfigCategory[];
  categoriesError: boolean;
  tokens: McpTokenRow[];
  tokensError: boolean;
  audit: McpAuditRow[];
  auditError: boolean;
  ai: ConfigAiStatus;
  aiError: boolean;
}

interface RawUserAiSettingsRow {
  provider: string | null;
  model: string | null;
  base_url: string | null;
}

interface RawAccountRow {
  id: string;
  name: string;
  kind: string;
  institution: string | null;
  card_mask: string | null;
  usable: boolean;
  outside_balance: boolean;
  is_active: boolean;
  note: string | null;
}

interface RawCategoryRow {
  id: string;
  name: string;
  direction: string;
  is_active: boolean;
}

const ACCOUNT_COLUMNS =
  "id, name, kind, institution, card_mask, usable, outside_balance, is_active, note";
const CATEGORY_COLUMNS = "id, name, direction, is_active";

function mapAccount(row: RawAccountRow): ConfigAccount {
  return {
    id: String(row.id),
    name: String(row.name),
    kind: String(row.kind),
    institution: row.institution ? String(row.institution) : null,
    cardMask: row.card_mask ? String(row.card_mask) : null,
    usable: row.usable === true,
    outsideBalance: row.outside_balance === true,
    isActive: row.is_active === true,
    note: row.note ? String(row.note) : null,
  };
}

function mapCategory(row: RawCategoryRow): ConfigCategory {
  return {
    id: String(row.id),
    name: String(row.name),
    direction: row.direction === "in" ? "in" : "out",
    isActive: row.is_active === true,
  };
}

/**
 * Loads accounts, categories and MCP token metadata for `/config` under RLS
 * (authenticated client + owner id). Token rows never include `token_hash`.
 */
export async function loadConfigData(ownerId: string): Promise<ConfigData> {
  const supabase = await createSupabaseServerClient();

  const [
    profileResult,
    accountsResult,
    categoriesResult,
    tokensResult,
    aiSettingsResult,
    auditResult,
  ] = await Promise.all([
    supabase
      .from("user_profiles")
      .select(
        "user_id, display_name, age, marital_status, household_size, income_contributors, monthly_income_cents, goals, notification_preference, onboarding_completed_at, onboarding_skipped_at",
      )
      .eq("user_id", ownerId)
      .maybeSingle<RawUserProfileRow>(),
    supabase.from("accounts").select(ACCOUNT_COLUMNS).order("name", { ascending: true }),
    supabase
      .from("categories")
      .select(CATEGORY_COLUMNS)
      .order("direction", { ascending: true })
      .order("name", { ascending: true }),
    listTokens(createSupabaseTokenStore(supabase, ownerId)),
    // Public columns only: the API key never leaves the server.
    supabase
      .from("user_ai_settings")
      .select("provider, model, base_url")
      .eq("user_id", ownerId)
      .maybeSingle<RawUserAiSettingsRow>(),
    // Owner-scoped audit trail (RLS audit_log_owner_select), metadata only.
    listRecentAudit(supabase, ownerId),
  ]);

  const envConfig = resolveAiConfig(env);
  const envAi = envConfig
    ? { provider: envConfig.provider, model: envConfig.model }
    : null;
  let userAi: ConfigAiStatus["user"] = null;
  if (!aiSettingsResult.error && aiSettingsResult.data) {
    const provider = normalizeAiProvider(aiSettingsResult.data.provider);
    userAi = {
      provider,
      model: modelForProvider(provider, aiSettingsResult.data.model),
      baseUrl: aiSettingsResult.data.base_url ?? null,
    };
  }
  const ai: ConfigAiStatus = {
    user: userAi,
    env: envAi,
    active: userAi
      ? { provider: userAi.provider, model: userAi.model, source: "user" }
      : envAi
        ? { provider: envAi.provider, model: envAi.model, source: "env" }
        : null,
  };

  const profile =
    profileResult.error || !profileResult.data
      ? null
      : mapUserProfileRow(profileResult.data);
  const accounts = accountsResult.error
    ? []
    : ((accountsResult.data ?? []) as RawAccountRow[]).map(mapAccount);
  const categories = categoriesResult.error
    ? []
    : ((categoriesResult.data ?? []) as RawCategoryRow[]).map(mapCategory);

  return {
    profile,
    profileError: Boolean(profileResult.error),
    accounts,
    accountsError: Boolean(accountsResult.error),
    categories,
    categoriesError: Boolean(categoriesResult.error),
    tokens: tokensResult.ok ? tokensResult.rows : [],
    tokensError: !tokensResult.ok,
    audit: auditResult.ok ? auditResult.rows : [],
    auditError: !auditResult.ok,
    ai,
    aiError: Boolean(aiSettingsResult.error),
  };
}
