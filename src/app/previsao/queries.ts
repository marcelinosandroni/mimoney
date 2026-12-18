import "server-only";

import { requireOwner } from "@/lib/auth/owner";
import type { BalanceAccount, BalanceTransaction } from "@/lib/domain/balance";
import type { ForecastSalary } from "@/lib/domain/forecast";
import { computePayroll } from "@/lib/domain/payroll";
import { Bill } from "@/lib/domain/schemas";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import {
  buildPrevisaoView,
  PREVISAO_AS_OF,
  PREVISAO_HORIZON,
  type PrevisaoView,
} from "./forecast-view";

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
  account_id: string;
  direction: BalanceTransaction["direction"];
  amount_cents: number | string;
  occurred_on: string;
  transfer_id: string | null;
  is_refund: boolean;
  refund_of_id: string | null;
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

const SALARY_BILL_ID = "salario-31";

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

/**
 * Read entrypoint for `/previsao` (TASK-5.1). Auth + cookie session under RLS
 * (`public.is_owner()`), never service_role. Fetches raw rows and hands them to
 * the pure `buildPrevisaoView`, which calls `lib/domain/forecast.ts`; no
 * business rule is evaluated in this file.
 */
export async function getPrevisaoView(): Promise<PrevisaoView> {
  await requireOwner();
  const supabase = await createSupabaseServerClient();

  const [accountsRes, transactionsRes, billsRes, settingsRes, salaryBillRes] =
    await Promise.all([
      supabase
        .from("accounts")
        .select("id, name, kind, card_mask, usable, outside_balance, opening_cents")
        .eq("is_active", true)
        .order("name")
        .returns<AccountRow[]>(),
      supabase
        .from("transactions")
        .select(
          "account_id, direction, amount_cents, occurred_on, transfer_id, is_refund, refund_of_id",
        )
        .lte("occurred_on", PREVISAO_AS_OF)
        .order("occurred_on", { ascending: true })
        .returns<TransactionRow[]>(),
      supabase
        .from("bills")
        .select(
          "id, kind, description, amount_min_cents, amount_max_cents, precision, due_on, status, recurrence, source, note, priority, paid_transaction_id",
        )
        .returns<BillRow[]>(),
      supabase
        .from("payroll_settings")
        .select(
          "gross_cents, vale_cents, health_cents, dental_cents, other_deductions_cents, dependents",
        )
        .eq("is_active", true)
        .maybeSingle<PayrollSettingsRow>(),
      supabase
        .from("bills")
        .select("due_on, amount_max_cents")
        .eq("id", SALARY_BILL_ID)
        .maybeSingle<{ due_on: string | null; amount_max_cents: number | string }>(),
    ]);

  for (const [table, result] of [
    ["accounts", accountsRes],
    ["transactions", transactionsRes],
    ["bills", billsRes],
    ["payroll_settings", settingsRes],
    ["bills (salario-31)", salaryBillRes],
  ] as const) {
    if (result.error) {
      throw new Error(`previsao query failed on ${table}: ${result.error.message}`);
    }
  }

  const accounts = ((accountsRes.data ?? []) as AccountRow[]).map(
    (row): BalanceAccount => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      card_mask: row.card_mask,
      usable: row.usable,
      outside_balance: row.outside_balance,
      opening_cents: toCents(row.opening_cents),
    }),
  );

  const transactions = ((transactionsRes.data ?? []) as TransactionRow[]).map(
    (row): BalanceTransaction => ({
      account_id: row.account_id,
      direction: row.direction,
      amount_cents: toCents(row.amount_cents),
      occurred_on: row.occurred_on,
      transfer_id: row.transfer_id,
      is_refund: row.is_refund,
      refund_of_id: row.refund_of_id,
    }),
  );

  const bills = ((billsRes.data ?? []) as BillRow[]).map((row) =>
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

  // Salary source of truth: active payroll_settings -> computePayroll(). While
  // no settings row exists, the monthly `salario-31` receivable carries the net
  // (R$ 2.422,93) and the payday (31/12) from the ledger import.
  const salaryDueOn = salaryBillRes.data?.due_on ?? null;
  let salary: ForecastSalary | undefined;
  if (salaryDueOn) {
    const settings = settingsRes.data;
    if (settings) {
      const payroll = computePayroll({
        grossCents: toCents(settings.gross_cents),
        valeCents: toCents(settings.vale_cents),
        healthCents: toCents(settings.health_cents),
        dentalCents: toCents(settings.dental_cents),
        otherDeductionsCents: toCents(settings.other_deductions_cents),
        dependents: settings.dependents,
      });
      salary = {
        date: salaryDueOn,
        netCents: payroll.netCents,
        label: "Salário líquido",
      };
    } else {
      salary = {
        date: salaryDueOn,
        netCents: toCents(salaryBillRes.data?.amount_max_cents ?? 0),
        label: "Salário líquido",
      };
    }
  }

  return buildPrevisaoView({
    asOfDate: PREVISAO_AS_OF,
    horizonDate: PREVISAO_HORIZON,
    balance: { accounts, transactions },
    bills,
    ...(salary ? { salary } : {}),
  });
}
