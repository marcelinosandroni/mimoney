import "server-only";

import { getOwner } from "@/lib/auth/owner";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import {
  mapUserProfileRow,
  type RawUserProfileRow,
  type UserProfile,
} from "./domain/profile";

const PROFILE_COLUMNS =
  "user_id, display_name, age, marital_status, household_size, income_contributors, monthly_income_cents, goals, notification_preference, onboarding_completed_at, onboarding_skipped_at";

/**
 * Reads the signed-in user's profile under RLS (cookie session client, never
 * service_role). Returns null when signed out or when no profile exists yet.
 */
export async function getUserProfile(): Promise<UserProfile | null> {
  const owner = await getOwner();
  if (!owner) return null;

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("user_profiles")
    .select(PROFILE_COLUMNS)
    .eq("user_id", owner.id)
    .maybeSingle<RawUserProfileRow>();

  if (error || !data) return null;
  return mapUserProfileRow(data);
}

export interface FinancialPresence {
  accounts: number;
  transactions: number;
  hasData: boolean;
}

/** Counts the user's own accounts and transactions under RLS. */
export async function getFinancialPresence(): Promise<FinancialPresence> {
  const supabase = await createSupabaseServerClient();
  const [accounts, transactions] = await Promise.all([
    supabase.from("accounts").select("id", { count: "exact", head: true }),
    supabase.from("transactions").select("id", { count: "exact", head: true }),
  ]);
  const accountCount = accounts.count ?? 0;
  const transactionCount = transactions.count ?? 0;
  return {
    accounts: accountCount,
    transactions: transactionCount,
    hasData: accountCount > 0 || transactionCount > 0,
  };
}

/**
 * First-login gate: existing profile (saved OR skipped) or existing financial
 * data means onboarding is done. Everything is read per authenticated user
 * under RLS, so a brand-new account never sees another user's rows.
 */
export async function needsOnboarding(): Promise<boolean> {
  const owner = await getOwner();
  if (!owner) return false;

  const profile = await getUserProfile();
  if (profile) return false;

  const presence = await getFinancialPresence();
  return !presence.hasData;
}
