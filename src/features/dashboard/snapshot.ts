/**
 * Dashboard snapshot (TASK-2.4) — pure projection over the ledger rows.
 *
 * Every business rule lives in `src/lib/domain/*`:
 *   - `computeBalance` decides what counts as available (cards never do);
 *   - `computeRealized` decides which transactions count, how refunds net and
 *     how transfers stay neutral;
 *   - `computeRefundNet` supplies the per-purchase netted exit used to split
 *     the realized exits across days and categories.
 *
 * This module only groups what the domain already decided. It asserts that the
 * grouped sums equal the realized totals, so a divergence fails loudly instead
 * of rendering a chart that does not add up to its KPI.
 */

import { computeBalance } from "@/lib/domain/balance";
import { computeRealized } from "@/lib/domain/realized";
import { computeRefundNet } from "@/lib/domain/refunds";
import { Bill, type BillKind } from "@/lib/domain/schemas";

/**
 * Default window of the dashboard: the golden ledger period (30/11–18/12).
 * `asOf` for available balance is the period end (18/12 = R$ 1.892,56).
 * A later task can make this a filter; the snapshot accepts `from`/`to`.
 */
export const DASHBOARD_PERIOD = { from: "2026-11-30", to: "2026-12-18" } as const;

export type DashboardAccountKind = "cash" | "bank" | "liquidity" | "card";
export type DashboardDirection = "in" | "out";

export interface DashboardAccountRow {
  id: string;
  name: string;
  kind: DashboardAccountKind;
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number;
}

export interface DashboardCategoryRow {
  id: string;
  name: string;
  direction: DashboardDirection;
}

export interface DashboardTransactionRow {
  id: string;
  occurred_on: string;
  account_id: string;
  direction: DashboardDirection;
  amount_cents: number;
  category_id: string | null;
  description: string;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
}

export interface DashboardBillRow {
  id: string;
  kind: BillKind;
  description: string;
  amount_min_cents: number;
  amount_max_cents: number;
  precision: "exact" | "estimate" | "range";
  due_on: string | null;
  status:
    | "aberto"
    | "pago"
    | "recebido"
    | "condicional"
    | "retido"
    | "zerado"
    | "a_renegociar";
  recurrence: "monthly" | "none";
  source: string | null;
  note: string | null;
  priority: number;
  paid_transaction_id: string | null;
}

export interface DashboardInput {
  accounts: readonly DashboardAccountRow[];
  categories: readonly DashboardCategoryRow[];
  transactions: readonly DashboardTransactionRow[];
  bills: readonly DashboardBillRow[];
  from?: string;
  to?: string;
}

export interface DashboardKpis {
  asOf: string;
  availableCents: number;
  entriesCents: number;
  exitsCents: number;
  netCents: number;
  consideredCount: number;
  grossCount: number;
  /** Accounts that sum to `availableCents` (cash + bank + liquidity). */
  balanceComponents: { accountId: string; name: string; balanceCents: number }[];
}

export interface DailyPoint {
  date: string;
  entriesCents: number;
  exitsCents: number;
}

export interface CategoryBar {
  /** Stable key for React (category id, or synthetic for the tail). */
  key: string;
  name: string;
  exitsCents: number;
  /** Fraction of realized exits (0..1). */
  share: number;
}

export type BillUrgency = "vencida" | "hoje" | "proxima";

export interface UpcomingBill {
  id: string;
  kind: BillKind;
  description: string;
  dueOn: string;
  amountMinCents: number;
  amountMaxCents: number;
  urgency: BillUrgency;
  daysUntil: number;
}

export interface DashboardSnapshot {
  period: { from: string; to: string };
  kpis: DashboardKpis;
  daily: DailyPoint[];
  categories: CategoryBar[];
  bills: UpcomingBill[];
}

const MAX_CATEGORY_BARS = 8;
const MAX_BILLS = 6;

function parseIsoDateParts(value: string): [number, number, number] {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return [y, m, d];
}

/** Calendar days between two ISO dates (`to - from`), UTC-based, no DST. */
function daysBetween(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = parseIsoDateParts(fromIso);
  const [ty, tm, td] = parseIsoDateParts(toIso);
  const from = Date.UTC(fy, fm - 1, fd);
  const to = Date.UTC(ty, tm - 1, td);
  return Math.round((to - from) / 86_400_000);
}

function eachIsoDate(fromIso: string, toIso: string): string[] {
  const [fy, fm, fd] = parseIsoDateParts(fromIso);
  const cursor = new Date(Date.UTC(fy, fm - 1, fd));
  const [ty, tm, td] = parseIsoDateParts(toIso);
  const end = Date.UTC(ty, tm - 1, td);
  const out: string[] = [];
  while (cursor.getTime() <= end) {
    const y = String(cursor.getUTCFullYear()).padStart(4, "0");
    const m = String(cursor.getUTCMonth() + 1).padStart(2, "0");
    const d = String(cursor.getUTCDate()).padStart(2, "0");
    out.push(`${y}-${m}-${d}`);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function parseBills(rows: readonly DashboardBillRow[]): Bill[] {
  return rows.map((row) =>
    Bill.parse({
      id: row.id,
      kind: row.kind,
      description: row.description,
      amountMinCents: row.amount_min_cents,
      amountMaxCents: row.amount_max_cents,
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
}

export function buildDashboardSnapshot(input: DashboardInput): DashboardSnapshot {
  const from = input.from ?? DASHBOARD_PERIOD.from;
  const to = input.to ?? DASHBOARD_PERIOD.to;

  // --- domain decision #1: realized totals and the exact considered set.
  const realized = computeRealized({
    transactions: input.transactions.map((row) => ({
      id: row.id,
      occurredOn: row.occurred_on,
      direction: row.direction,
      amountCents: row.amount_cents,
      isRefund: row.is_refund,
      refundOfId: row.refund_of_id,
      transferId: row.transfer_id,
    })),
    from,
    to,
  });

  // --- domain decision #2: available balance as of the period end.
  const balance = computeBalance({
    accounts: input.accounts.map((account) => ({
      id: account.id,
      name: account.name,
      kind: account.kind,
      usable: account.usable,
      outside_balance: account.outside_balance,
      opening_cents: account.opening_cents,
    })),
    transactions: input.transactions.map((row) => ({
      account_id: row.account_id,
      direction: row.direction,
      amount_cents: row.amount_cents,
      occurred_on: row.occurred_on,
      transfer_id: row.transfer_id,
      is_refund: row.is_refund,
      refund_of_id: row.refund_of_id,
    })),
    asOf: to,
  });

  // --- domain decision #3: per-purchase netted exit (partial refunds only;
  // fully refunded purchases are already out of `consideredIds`).
  const inPeriod = input.transactions.filter(
    (row) => row.occurred_on >= from && row.occurred_on <= to,
  );
  const ledger = inPeriod.filter((row) => row.transfer_id == null && !row.is_refund);
  const ledgerIds = new Set(ledger.map((row) => row.id));
  const refundsInScope = inPeriod.filter(
    (row) =>
      row.transfer_id == null &&
      row.is_refund &&
      row.refund_of_id != null &&
      ledgerIds.has(row.refund_of_id),
  );
  const refundNet = computeRefundNet(
    [...ledger, ...refundsInScope].map((row) => ({
      id: row.id,
      occurredOn: row.occurred_on,
      direction: row.direction,
      amountCents: row.amount_cents,
      isRefund: row.is_refund,
      refundOfId: row.refund_of_id,
      transferId: row.transfer_id,
    })),
    { autoPair: false },
  );
  const netExitByPurchase = new Map(
    refundNet.purchases.map((purchase) => [purchase.purchaseId, purchase.netExitCents]),
  );

  // --- grouping only. The domain already decided what is in and for how much.
  const dailyByDate = new Map<string, DailyPoint>();
  for (const date of eachIsoDate(from, to)) {
    dailyByDate.set(date, { date, entriesCents: 0, exitsCents: 0 });
  }

  const categoryNames = new Map(input.categories.map((row) => [row.id, row.name]));
  const categoryTotals = new Map<
    string,
    { id: string | null; name: string; exitsCents: number }
  >();
  const considered = new Set(realized.consideredIds);
  let groupedEntries = 0;
  let groupedExits = 0;

  for (const row of ledger) {
    if (!considered.has(row.id)) continue;
    const point = dailyByDate.get(row.occurred_on);
    if (!point) continue;

    if (row.direction === "in") {
      point.entriesCents += row.amount_cents;
      groupedEntries += row.amount_cents;
      continue;
    }

    const amountCents = netExitByPurchase.get(row.id) ?? row.amount_cents;
    point.exitsCents += amountCents;
    groupedExits += amountCents;

    const key = row.category_id ?? "__sem_categoria__";
    const bucket = categoryTotals.get(key) ?? {
      id: row.category_id,
      name: row.category_id
        ? (categoryNames.get(row.category_id) ?? "Sem categoria")
        : "Sem categoria",
      exitsCents: 0,
    };
    bucket.exitsCents += amountCents;
    categoryTotals.set(key, bucket);
  }

  if (groupedEntries !== realized.entriesCents || groupedExits !== realized.exitsCents) {
    throw new Error(
      `dashboard grouping diverged from realized domain: ` +
        `entries ${groupedEntries} vs ${realized.entriesCents}, ` +
        `exits ${groupedExits} vs ${realized.exitsCents}`,
    );
  }

  const sortedCategories = [...categoryTotals.values()]
    .filter((bucket) => bucket.exitsCents > 0)
    .sort((a, b) => b.exitsCents - a.exitsCents);
  const topCategories = sortedCategories.slice(0, MAX_CATEGORY_BARS - 1);
  const tail = sortedCategories.slice(MAX_CATEGORY_BARS - 1);
  const categoryRows: { key: string; name: string; exitsCents: number }[] =
    topCategories.map((bucket) => ({
      key: bucket.id ?? "__sem_categoria__",
      name: bucket.name,
      exitsCents: bucket.exitsCents,
    }));
  if (tail.length > 0) {
    categoryRows.push({
      key: "__outras__",
      name: "Outras",
      exitsCents: tail.reduce((total, bucket) => total + bucket.exitsCents, 0),
    });
  }
  const categories: CategoryBar[] = categoryRows
    .slice(0, MAX_CATEGORY_BARS)
    .map((bucket) => ({
      ...bucket,
      share: realized.exitsCents > 0 ? bucket.exitsCents / realized.exitsCents : 0,
    }));

  // --- short list of open bills with a due date (overdue first, then soonest).
  const openBills = parseBills(input.bills)
    .filter((bill) => bill.status === "aberto" && bill.dueOn !== null)
    .sort((a, b) => {
      const byDate = (a.dueOn ?? "").localeCompare(b.dueOn ?? "");
      if (byDate !== 0) return byDate;
      return a.priority - b.priority;
    })
    .slice(0, MAX_BILLS);

  const bills: UpcomingBill[] = openBills.map((bill) => {
    const dueOn = bill.dueOn as string;
    const daysUntil = daysBetween(to, dueOn);
    const urgency: BillUrgency =
      daysUntil < 0 ? "vencida" : daysUntil === 0 ? "hoje" : "proxima";
    return {
      id: bill.id,
      kind: bill.kind,
      description: bill.description,
      dueOn,
      amountMinCents: bill.amountMinCents,
      amountMaxCents: bill.amountMaxCents,
      urgency,
      daysUntil,
    };
  });

  return {
    period: { from, to },
    kpis: {
      asOf: to,
      availableCents: balance.availableCents,
      entriesCents: realized.entriesCents,
      exitsCents: realized.exitsCents,
      netCents: realized.netCents,
      consideredCount: realized.consideredCount,
      grossCount: realized.grossCount,
      balanceComponents: balance.components
        .filter((component) => component.balanceCents !== 0)
        .map((component) => ({
          accountId: component.accountId,
          name: component.name,
          balanceCents: component.balanceCents,
        })),
    },
    daily: [...dailyByDate.values()],
    categories,
    bills,
  };
}
