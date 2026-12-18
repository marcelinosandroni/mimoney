import "server-only";

import { Bill } from "@/lib/domain/schemas";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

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
