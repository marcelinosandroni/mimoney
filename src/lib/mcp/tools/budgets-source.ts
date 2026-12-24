/**
 * Supabase-backed `BudgetSource` for the MCP budget tools (MIMONEY-MCP-03).
 *
 * Server-only: service_role client (bypasses RLS), so EVERY query filters
 * `owner_id` explicitly. `budgets.month` is a date on the first day of the
 * month; tools speak `YYYY-MM` and this source converts at the boundary.
 */

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type {
  Budget,
  BudgetListFilter,
  BudgetSource,
  BudgetUpsertValues,
} from "./budgets";

const BUDGET_COLS = "id, category_id, month, amount_cents, note";

interface BudgetRow {
  id: string;
  category_id: string | null;
  month: string;
  amount_cents: number | string;
  note: string | null;
}

interface CategoryRow {
  id: string;
  name: string;
}

function dbError(action: string, error: { message?: string; code?: string }): Error {
  const detail = error.message ?? JSON.stringify(error);
  return new Error(`${action}: ${detail}`);
}

export function monthToDate(month: string): string {
  return `${month}-01`;
}

function rowMonth(row: BudgetRow): string {
  return String(row.month).slice(0, 7);
}

function rowToBudget(row: BudgetRow, categoryName: string | null): Budget {
  return {
    id: row.id,
    categoryId: row.category_id ?? null,
    categoryName,
    month: rowMonth(row),
    amountCents: Number(row.amount_cents),
    note: row.note ?? null,
  };
}

export function createSupabaseBudgetSource(
  client: SupabaseClient = supabaseAdmin,
): BudgetSource {
  async function categoryNameFor(
    ownerId: string,
    categoryId: string | null,
  ): Promise<string | null> {
    if (categoryId === null) return null;
    const { data, error } = await client
      .from("categories")
      .select("name")
      .eq("owner_id", ownerId)
      .eq("id", categoryId)
      .maybeSingle();
    if (error) throw dbError("consultar categoria do orçamento", error);
    return (data as { name: string } | null)?.name ?? null;
  }

  async function withNames(ownerId: string, rows: BudgetRow[]): Promise<Budget[]> {
    const ids = [
      ...new Set(rows.map((row) => row.category_id).filter(Boolean)),
    ] as string[];
    const names = new Map<string, string>();
    if (ids.length > 0) {
      const { data, error } = await client
        .from("categories")
        .select("id, name")
        .eq("owner_id", ownerId)
        .in("id", ids);
      if (error) throw dbError("consultar categorias dos orçamentos", error);
      for (const row of (data ?? []) as CategoryRow[]) names.set(row.id, row.name);
    }
    return rows.map((row) =>
      rowToBudget(row, row.category_id ? (names.get(row.category_id) ?? null) : null),
    );
  }

  async function findRow(
    ownerId: string,
    categoryId: string | null,
    month: string,
  ): Promise<BudgetRow | null> {
    let query = client
      .from("budgets")
      .select(BUDGET_COLS)
      .eq("owner_id", ownerId)
      .eq("month", monthToDate(month));
    query =
      categoryId === null
        ? query.is("category_id", null)
        : query.eq("category_id", categoryId);
    const { data, error } = await query.maybeSingle();
    if (error) throw dbError("consultar orçamento", error);
    return (data as BudgetRow | null) ?? null;
  }

  return {
    async listBudgets(ownerId: string, filter: BudgetListFilter) {
      let query = client.from("budgets").select(BUDGET_COLS).eq("owner_id", ownerId);
      if (filter.month !== undefined)
        query = query.eq("month", monthToDate(filter.month));
      if (filter.categoryId === null) {
        query = query.is("category_id", null);
      } else if (typeof filter.categoryId === "string") {
        query = query.eq("category_id", filter.categoryId);
      }
      const { data, error } = await query
        .order("month", { ascending: false })
        .returns<BudgetRow[]>();
      if (error) throw dbError("listar orçamentos", error);
      const rows = ((data ?? []) as BudgetRow[]).sort((a, b) => {
        const byMonth = rowMonth(b).localeCompare(rowMonth(a));
        if (byMonth !== 0) return byMonth;
        return (a.category_id ?? "").localeCompare(b.category_id ?? "");
      });
      return withNames(ownerId, rows);
    },

    async getBudget(ownerId: string, id: string) {
      const { data, error } = await client
        .from("budgets")
        .select(BUDGET_COLS)
        .eq("owner_id", ownerId)
        .eq("id", id)
        .maybeSingle();
      if (error) throw dbError("consultar orçamento", error);
      const row = (data as BudgetRow | null) ?? null;
      if (!row) return null;
      return rowToBudget(row, await categoryNameFor(ownerId, row.category_id ?? null));
    },

    async findBudget(ownerId: string, categoryId: string | null, month: string) {
      const row = await findRow(ownerId, categoryId, month);
      if (!row) return null;
      return rowToBudget(row, await categoryNameFor(ownerId, row.category_id ?? null));
    },

    async findCategory(ownerId: string, categoryId: string) {
      const { data, error } = await client
        .from("categories")
        .select("id, name")
        .eq("owner_id", ownerId)
        .eq("id", categoryId)
        .maybeSingle();
      if (error) throw dbError("consultar categoria", error);
      if (!data) return null;
      const row = data as CategoryRow;
      return { id: row.id, name: row.name };
    },

    async insertBudget(ownerId: string, values: BudgetUpsertValues) {
      const { data, error } = await client
        .from("budgets")
        .insert({
          owner_id: ownerId,
          category_id: values.categoryId,
          month: monthToDate(values.month),
          amount_cents: values.amountCents,
          note: values.note,
        })
        .select(BUDGET_COLS)
        .single();
      if (error) {
        if (error.code === "23505") {
          throw new Error(
            `já existe orçamento para ${values.month} (restrição única owner/categoria/mês)`,
          );
        }
        throw dbError("criar orçamento", error);
      }
      const row = data as BudgetRow;
      return rowToBudget(row, await categoryNameFor(ownerId, row.category_id ?? null));
    },

    async updateBudget(ownerId: string, id: string, values: BudgetUpsertValues) {
      const { data, error } = await client
        .from("budgets")
        .update({
          category_id: values.categoryId,
          month: monthToDate(values.month),
          amount_cents: values.amountCents,
          note: values.note,
        })
        .eq("owner_id", ownerId)
        .eq("id", id)
        .select(BUDGET_COLS)
        .single();
      if (error) {
        if (error.code === "23505") {
          throw new Error(
            `já existe outro orçamento para ${values.month} (restrição única owner/categoria/mês)`,
          );
        }
        throw dbError("atualizar orçamento", error);
      }
      const row = data as BudgetRow;
      return rowToBudget(row, await categoryNameFor(ownerId, row.category_id ?? null));
    },
  };
}
