import "server-only";

import type { TransactionInput } from "@/lib/domain/schemas";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import type { LancamentosFilters } from "./schema";

export type LancamentosDirection = "in" | "out";

export interface LancamentoRow {
  id: string;
  occurredOn: string;
  accountId: string;
  direction: LancamentosDirection;
  amountCents: number;
  categoryId: string | null;
  description: string;
  detail: string | null;
  source: TransactionInput["source"];
  isRefund: boolean;
  refundOfId: string | null;
  transferId: string | null;
}

export interface LancamentoViewRow extends LancamentoRow {
  accountName: string;
  categoryName: string | null;
}

export interface AccountOption {
  id: string;
  name: string;
  kind: string;
  isActive: boolean;
}

export interface CategoryOption {
  id: string;
  name: string;
  direction: LancamentosDirection;
  isActive: boolean;
}

export interface LancamentosList {
  rows: LancamentoRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface RawTransactionRow {
  id: string;
  occurred_on: string;
  account_id: string;
  direction: LancamentosDirection;
  amount_cents: number | string;
  category_id: string | null;
  description: string;
  detail: string | null;
  source: string | null;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
}

interface RawAccountRow {
  id: string;
  name: string;
  kind: string;
  is_active: boolean;
}

interface RawCategoryRow {
  id: string;
  name: string;
  direction: LancamentosDirection;
  is_active: boolean;
}

const TRANSACTION_COLUMNS =
  "id, occurred_on, account_id, direction, amount_cents, category_id, description, detail, source, is_refund, refund_of_id, transfer_id";

const VALID_SOURCES: readonly TransactionInput["source"][] = [
  "manual",
  "csv_import",
  "payroll",
  "system",
];

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function toSource(value: string | null): TransactionInput["source"] {
  return value !== null && (VALID_SOURCES as readonly string[]).includes(value)
    ? (value as TransactionInput["source"])
    : "manual";
}

function mapTransaction(row: RawTransactionRow): LancamentoRow {
  return {
    id: row.id,
    occurredOn: row.occurred_on,
    accountId: row.account_id,
    direction: row.direction,
    amountCents: toCents(row.amount_cents),
    categoryId: row.category_id,
    description: row.description,
    detail: row.detail,
    source: toSource(row.source),
    isRefund: row.is_refund,
    refundOfId: row.refund_of_id,
    transferId: row.transfer_id,
  };
}

/**
 * Reads one page of the ledger under RLS (cookie session), newest first.
 * Filters are already validated by `parseLancamentosSearchParams`.
 */
export async function fetchLancamentos(
  filters: LancamentosFilters,
): Promise<LancamentosList> {
  const supabase = await createSupabaseServerClient();

  async function runPage(page: number) {
    let query = supabase
      .from("transactions")
      .select(TRANSACTION_COLUMNS, { count: "exact" });

    if (filters.from) query = query.gte("occurred_on", filters.from);
    if (filters.to) query = query.lte("occurred_on", filters.to);
    if (filters.accountId) query = query.eq("account_id", filters.accountId);
    if (filters.categoryId) query = query.eq("category_id", filters.categoryId);
    if (filters.direction) query = query.eq("direction", filters.direction);

    const offset = (page - 1) * filters.limit;
    const { data, error, count } = await query
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + filters.limit - 1)
      .returns<RawTransactionRow[]>();

    if (error) {
      // PostgREST answers 416 (PGRST103) when the offset is past the last row.
      // Count the filtered set and load the real last page instead of surfacing
      // an error boundary for a hand-edited/old `?page=`.
      if (error.code === "PGRST103") {
        let countQuery = supabase
          .from("transactions")
          .select("id", { count: "exact", head: true });
        if (filters.from) countQuery = countQuery.gte("occurred_on", filters.from);
        if (filters.to) countQuery = countQuery.lte("occurred_on", filters.to);
        if (filters.accountId)
          countQuery = countQuery.eq("account_id", filters.accountId);
        if (filters.categoryId)
          countQuery = countQuery.eq("category_id", filters.categoryId);
        if (filters.direction) countQuery = countQuery.eq("direction", filters.direction);
        const { count: totalCount, error: countError } = await countQuery;
        if (countError) {
          throw new Error(`Falha ao carregar lançamentos: ${countError.message}`);
        }
        const lastPage = Math.max(1, Math.ceil((totalCount ?? 0) / filters.limit));
        if (lastPage !== page) return runPage(lastPage);
      }
      throw new Error(`Falha ao carregar lançamentos: ${error.message}`);
    }

    const total = count ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / filters.limit));
    return {
      rows: (data ?? []).map(mapTransaction),
      total,
      page,
      limit: filters.limit,
      totalPages,
    };
  }

  const firstPage = await runPage(filters.page);
  if (
    firstPage.rows.length === 0 &&
    firstPage.total > 0 &&
    filters.page > firstPage.totalPages
  ) {
    return runPage(firstPage.totalPages);
  }
  return firstPage;
}

/**
 * Full ledger slice (minimal columns) used only to resolve visual badges
 * (refund pairs and transfer counterparts that may live on another page).
 * Never used for totals — KPIs keep coming from `lib/domain/*`.
 */
export async function fetchLancamentoLedger(): Promise<LancamentoRow[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .returns<RawTransactionRow[]>();

  if (error) {
    throw new Error(`Falha ao carregar vínculos dos lançamentos: ${error.message}`);
  }
  return (data ?? []).map(mapTransaction);
}

/** One transaction by id, scoped by RLS. `null` when missing/not owned. */
export async function getLancamento(id: string): Promise<LancamentoRow | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("id", id)
    .maybeSingle()
    .returns<RawTransactionRow | null>();

  if (error) {
    throw new Error(`Falha ao carregar lançamento: ${error.message}`);
  }
  return data ? mapTransaction(data) : null;
}

export async function listAccountOptions(): Promise<AccountOption[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("accounts")
    .select("id, name, kind, is_active")
    .order("name", { ascending: true })
    .returns<RawAccountRow[]>();

  if (error) throw new Error(`Falha ao carregar contas: ${error.message}`);
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    isActive: row.is_active,
  }));
}

export async function listCategoryOptions(): Promise<CategoryOption[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, direction, is_active")
    .order("name", { ascending: true })
    .returns<RawCategoryRow[]>();

  if (error) throw new Error(`Falha ao carregar categorias: ${error.message}`);
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    direction: row.direction,
    isActive: row.is_active,
  }));
}
