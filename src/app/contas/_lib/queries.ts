import "server-only";

import { Bill } from "@/lib/domain/schemas";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import type { PayAccountOption, PayCategoryOption } from "./pay";

interface RawBillRow {
  id: string;
  kind: Bill["kind"];
  description: string;
  amount_min_cents: number | string;
  amount_max_cents: number | string;
  precision: Bill["precision"];
  due_on: string | null;
  status: Bill["status"];
  recurrence: Bill["recurrence"];
  source: string | null;
  note: string | null;
  priority: number;
  paid_transaction_id: string | null;
}

const BILL_COLUMNS =
  "id, kind, description, amount_min_cents, amount_max_cents, precision, due_on, status, recurrence, source, note, priority, paid_transaction_id";

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function toBill(row: RawBillRow): Bill {
  return Bill.parse({
    id: row.id,
    kind: row.kind,
    description: row.description,
    amountMinCents: toCents(row.amount_min_cents),
    amountMaxCents: toCents(row.amount_max_cents),
    precision: row.precision,
    dueOn: row.due_on,
    status: row.status,
    recurrence: row.recurrence,
    source: row.source,
    note: row.note,
    priority: row.priority,
    paidTransactionId: row.paid_transaction_id,
  });
}

/**
 * Reads every bill under RLS (cookie session). Grouping/ordering is done in
 * the pure `view.ts`; no business rule lives in this query.
 */
export async function fetchContasBills(): Promise<Bill[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("bills")
    .select(BILL_COLUMNS)
    .order("id", { ascending: true })
    .returns<RawBillRow[]>();

  if (error) {
    throw new Error(`Falha ao carregar contas: ${error.message}`);
  }
  return (data ?? []).map(toBill);
}

/** Single bill by id (RLS scoped); `null` when missing. Used by the pay action. */
export async function fetchContaBill(id: string): Promise<Bill | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("bills")
    .select(BILL_COLUMNS)
    .eq("id", id)
    .maybeSingle<RawBillRow>();

  if (error) {
    throw new Error(`Falha ao carregar conta: ${error.message}`);
  }
  return data ? toBill(data) : null;
}

interface RawPayAccountRow {
  id: string;
  name: string;
  is_active: boolean;
}

interface RawPayCategoryRow {
  id: string;
  name: string;
  direction: "in" | "out";
  is_active: boolean;
}

/** Accounts offered in the pay/receive form (RLS scoped, name order). */
export async function listPayAccounts(): Promise<PayAccountOption[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("accounts")
    .select("id, name, is_active")
    .order("name", { ascending: true })
    .returns<RawPayAccountRow[]>();

  if (error) throw new Error(`Falha ao carregar contas: ${error.message}`);
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    isActive: row.is_active,
  }));
}

/** Categories offered in the pay/receive form (optional, direction filtered in UI). */
export async function listPayCategories(): Promise<PayCategoryOption[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, direction, is_active")
    .order("name", { ascending: true })
    .returns<RawPayCategoryRow[]>();

  if (error) throw new Error(`Falha ao carregar categorias: ${error.message}`);
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    direction: row.direction,
    isActive: row.is_active,
  }));
}
