/**
 * Supabase-backed `ReadSource` for the MCP read tools (TASK-3.3).
 *
 * Server-only: uses the service_role client (never reaches the browser) and
 * scopes every query by `owner_id` (the token's owner). No business rule lives
 * here — rows are only mapped to the shapes that `lib/domain/*` consumes
 * (`BalanceAccount`, `SourceTransaction`, `Bill`, `ForecastSalary`).
 */

import "server-only";

import type { BalanceAccount } from "@/lib/domain/balance";
import type { ForecastSalary } from "@/lib/domain/forecast";
import { computePayroll } from "@/lib/domain/payroll";
import { Bill } from "@/lib/domain/schemas";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type { ReadSource, SourceTransaction } from "./read";

interface AccountRow {
  id: string;
  name: string;
  kind: BalanceAccount["kind"];
  card_mask: string | null;
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number | string;
}

interface TransactionRow {
  id: string;
  occurred_on: string;
  account_id: string;
  category_id: string | null;
  direction: "in" | "out";
  amount_cents: number | string;
  description: string;
  detail: string | null;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
  source: string | null;
}

interface CategoryRow {
  id: string;
  name: string;
}

interface BillRow {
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

interface PayrollSettingsRow {
  gross_cents: number | string;
  vale_cents: number | string;
  health_cents: number | string;
  dental_cents: number | string;
  other_deductions_cents: number | string;
  dependents: number;
}

/** `bigint` columns may arrive as number or string depending on the client. */
function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

/** Monthly receivable bill that carries the payday + net salary (contas.csv). */
const SALARY_BILL_ID = "salario-31";

export function createSupabaseReadSource(): ReadSource {
  return {
    async accounts(ownerId) {
      const { data, error } = await supabaseAdmin
        .from("accounts")
        .select("id, name, kind, card_mask, usable, outside_balance, opening_cents")
        .eq("owner_id", ownerId)
        .eq("is_active", true)
        .order("name");
      if (error) throw new Error(`accounts: ${error.message}`);
      return ((data ?? []) as AccountRow[]).map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        card_mask: row.card_mask,
        usable: row.usable,
        outside_balance: row.outside_balance,
        opening_cents: toCents(row.opening_cents),
      }));
    },

    async transactions(ownerId) {
      const [txnRes, accRes, catRes] = await Promise.all([
        supabaseAdmin
          .from("transactions")
          .select(
            "id, occurred_on, account_id, category_id, direction, amount_cents, description, detail, is_refund, refund_of_id, transfer_id, source",
          )
          .eq("owner_id", ownerId),
        supabaseAdmin.from("accounts").select("id, name").eq("owner_id", ownerId),
        supabaseAdmin.from("categories").select("id, name").eq("owner_id", ownerId),
      ]);
      if (txnRes.error) throw new Error(`transactions: ${txnRes.error.message}`);
      if (accRes.error) throw new Error(`accounts: ${accRes.error.message}`);
      if (catRes.error) throw new Error(`categories: ${catRes.error.message}`);

      const accountNames = new Map(
        ((accRes.data ?? []) as { id: string; name: string }[]).map((row) => [
          row.id,
          row.name,
        ]),
      );
      const categoryNames = new Map(
        ((catRes.data ?? []) as CategoryRow[]).map((row) => [row.id, row.name]),
      );

      return ((txnRes.data ?? []) as TransactionRow[]).map(
        (row): SourceTransaction => ({
          id: row.id,
          occurredOn: row.occurred_on,
          accountId: row.account_id,
          accountName: accountNames.get(row.account_id) ?? row.account_id,
          direction: row.direction,
          amountCents: toCents(row.amount_cents),
          categoryId: row.category_id,
          categoryName: row.category_id
            ? (categoryNames.get(row.category_id) ?? null)
            : null,
          description: row.description,
          detail: row.detail,
          isRefund: row.is_refund,
          refundOfId: row.refund_of_id,
          transferId: row.transfer_id,
          source: row.source,
        }),
      );
    },

    async bills(ownerId) {
      const { data, error } = await supabaseAdmin
        .from("bills")
        .select(
          "id, kind, description, amount_min_cents, amount_max_cents, precision, due_on, status, recurrence, source, note, priority, paid_transaction_id",
        )
        .eq("owner_id", ownerId);
      if (error) throw new Error(`bills: ${error.message}`);
      return ((data ?? []) as BillRow[]).map((row) =>
        Bill.parse({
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
        }),
      );
    },

    async salary(ownerId): Promise<ForecastSalary | null> {
      // Source of truth: the active `payroll_settings` row -> computePayroll().
      // The fixture DB has no payroll_settings row yet, so the fallback is the
      // monthly `salario-31` receivable bill, which already stores the net
      // (R$ 2.422,93) and the payday (31/12) from contas.csv.
      const [settingsRes, billRes] = await Promise.all([
        supabaseAdmin
          .from("payroll_settings")
          .select(
            "gross_cents, vale_cents, health_cents, dental_cents, other_deductions_cents, dependents",
          )
          .eq("owner_id", ownerId)
          .eq("is_active", true)
          .maybeSingle(),
        supabaseAdmin
          .from("bills")
          .select("due_on, amount_max_cents")
          .eq("owner_id", ownerId)
          .eq("id", SALARY_BILL_ID)
          .maybeSingle(),
      ]);
      if (settingsRes.error)
        throw new Error(`payroll_settings: ${settingsRes.error.message}`);
      if (billRes.error) throw new Error(`bills: ${billRes.error.message}`);

      const dueOn = billRes.data?.due_on ?? null;
      if (!dueOn) return null;

      const settings = settingsRes.data as PayrollSettingsRow | null;
      if (settings) {
        const payroll = computePayroll({
          grossCents: toCents(settings.gross_cents),
          valeCents: toCents(settings.vale_cents),
          healthCents: toCents(settings.health_cents),
          dentalCents: toCents(settings.dental_cents),
          otherDeductionsCents: toCents(settings.other_deductions_cents),
          dependents: settings.dependents,
        });
        return { date: dueOn, netCents: payroll.netCents, label: "Salário líquido" };
      }

      return {
        date: dueOn,
        netCents: toCents(billRes.data?.amount_max_cents ?? 0),
        label: "Salário líquido (conta a receber salario-31)",
      };
    },
  };
}
