import "server-only";

import { requireOwner } from "@/lib/auth/owner";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import {
  buildDashboardSnapshot,
  DASHBOARD_PERIOD,
  type DashboardAccountRow,
  type DashboardBillRow,
  type DashboardCategoryRow,
  type DashboardSnapshot,
  type DashboardTransactionRow,
} from "./snapshot";

/**
 * Read entrypoint for the dashboard (SDD/ARCHITECTURE.md: queries.ts owns auth
 * + read). Uses the cookie session under RLS (`public.is_owner()`), never
 * service_role, then hands raw rows to the pure snapshot builder — all rules
 * stay in `lib/domain/*`.
 */
export async function getDashboardSnapshot(): Promise<DashboardSnapshot> {
  await requireOwner();
  const supabase = await createSupabaseServerClient();

  const [accounts, categories, transactions, bills] = await Promise.all([
    supabase
      .from("accounts")
      .select("id,name,kind,usable,outside_balance,opening_cents")
      .order("name")
      .returns<DashboardAccountRow[]>(),
    supabase
      .from("categories")
      .select("id,name,direction")
      .order("name")
      .returns<DashboardCategoryRow[]>(),
    supabase
      .from("transactions")
      .select(
        "id,occurred_on,account_id,direction,amount_cents,category_id,description,is_refund,refund_of_id,transfer_id",
      )
      .lte("occurred_on", DASHBOARD_PERIOD.to)
      .order("occurred_on", { ascending: true })
      .returns<DashboardTransactionRow[]>(),
    supabase
      .from("bills")
      .select(
        "id,kind,description,amount_min_cents,amount_max_cents,precision,due_on,status,recurrence,source,note,priority,paid_transaction_id",
      )
      .eq("status", "aberto")
      .not("due_on", "is", null)
      .order("due_on", { ascending: true })
      .returns<DashboardBillRow[]>(),
  ]);

  for (const [table, result] of [
    ["accounts", accounts],
    ["categories", categories],
    ["transactions", transactions],
    ["bills", bills],
  ] as const) {
    if (result.error) {
      throw new Error(`dashboard query failed on ${table}: ${result.error.message}`);
    }
  }

  return buildDashboardSnapshot({
    accounts: accounts.data ?? [],
    categories: categories.data ?? [],
    transactions: transactions.data ?? [],
    bills: bills.data ?? [],
  });
}
