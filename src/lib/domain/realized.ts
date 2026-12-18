/**
 * Realized domain (TASK-1.5) — "realizado" totals for a closed period.
 *
 * Pure module: no I/O, no framework imports, no real clock. All money is
 * integer cents (`number` holding safe integers, matching the shared
 * `schemas.ts` primitives and Postgres `bigint` columns); floats are rejected,
 * never rounded.
 *
 * Rules (plan §3 rules 1, 2, 11, 12, 13):
 *   - Transfers (`transferId != null`, camel or snake) NEVER count: CDB
 *     apply/redeem and cash<->C6 legs are neutral for realized totals.
 *   - Refunds (`isRefund === true`) are NEVER entries and NEVER counted. They
 *     only act through pairing (`refundOfId` -> purchase id):
 *       * full cancellation: linked refunds sum >= purchase amount -> the
 *         purchase is "compra integralmente anulada", removed from exits and
 *         from the considered count (both legs leave the count, §3.13);
 *       * partial refund: purchase stays counted and its exit value is netted
 *         (`amountCents - linkedRefundsCents`);
 *       * pending refund (no purchase in the period): leaves entries only and
 *         is reported in `refunds.pendingIds` so the UI can surface it.
 *   - Count criterion (§3.13): `consideredCount = grossCount - refunds -
 *     annulled purchases - transfer legs`. On the golden fixture:
 *     126 - 9 refunds - 6 fully cancelled purchases - 1 CDB apply = 110.
 *   - Period is inclusive on both ends (`from <= occurredOn <= to`, ISO dates
 *     compared as `YYYY-MM-DD` strings).
 *
 * Golden numbers (fixtures 30/11–18/12, rule §3): entries 10.247,00; exits
 * 8.129,49; net 2.117,51; 110 considered transactions.
 */

import { z } from "zod";
import { computeRefundNet } from "./refunds";
import { Direction, Id, IsoDate, PositiveMoneyCents } from "./schemas";

// ------------------------------------------------------------------- schemas

/** Normalized transaction as consumed by the realized domain. */
export const RealizedTransactionSchema = z
  .object({
    id: Id,
    occurredOn: IsoDate,
    direction: Direction,
    amountCents: PositiveMoneyCents,
    isRefund: z.boolean().default(false),
    refundOfId: Id.nullish(),
    transferId: Id.nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.isRefund && value.transferId != null) {
      ctx.addIssue({
        code: "custom",
        path: ["isRefund"],
        message: "transfer legs cannot be refunds",
      });
    }
  });
export type RealizedTransaction = z.infer<typeof RealizedTransactionSchema>;

/** Raw row accepted from persistence (camelCase domain or snake_case db row). */
export interface RealizedTransactionRow {
  id: string;
  direction: "in" | "out";
  occurredOn?: string;
  occurred_on?: string;
  amountCents?: number;
  amount_cents?: number;
  isRefund?: boolean;
  is_refund?: boolean;
  refundOfId?: string | null;
  refund_of_id?: string | null;
  transferId?: string | null;
  transfer_id?: string | null;
  /** Extra columns (category, description, account, ...) are ignored. */
  [key: string]: unknown;
}

export const RealizedPeriodSchema = z
  .object({
    from: IsoDate,
    to: IsoDate,
  })
  .refine((value) => value.from <= value.to, {
    path: ["to"],
    message: "from must be <= to",
  });
export type RealizedPeriod = z.infer<typeof RealizedPeriodSchema>;

export interface RealizedInput {
  transactions: readonly RealizedTransactionRow[];
  /** Inclusive start date `YYYY-MM-DD`. */
  from: string;
  /** Inclusive end date `YYYY-MM-DD`. */
  to: string;
}

export interface RealizedParsedInput {
  transactions: RealizedTransaction[];
  from: string;
  to: string;
}

// -------------------------------------------------------------------- result

export interface RealizedExclusions {
  /** Transfer legs in the period (CDB apply/redeem, cash<->C6): never count. */
  transferLegsCount: number;
  /** Refund entries in the period (`isRefund === true`): never entries/out. */
  refundsCount: number;
  refundsCents: number;
  /** Purchases fully cancelled by linked refunds: removed from count/exits. */
  annulledPurchasesCount: number;
  annulledPurchasesCents: number;
}

export interface RealizedRefundSummary {
  /** Sum of every refund entry in the period (golden: 609,45). */
  totalCents: number;
  /** Refunds linked to a purchase in the period. */
  pairedCount: number;
  pairedCents: number;
  /** Refunds with no matching purchase in the period (e.g. Beach Class 180,00). */
  pendingCount: number;
  pendingCents: number;
  pendingIds: string[];
}

export interface RealizedResult {
  from: string;
  to: string;
  /** Entradas do realizado (non-refund `in`), cents. */
  entriesCents: number;
  /** Saídas do realizado (non-refund `out`, netted/annulled), cents. */
  exitsCents: number;
  /** Sobra do período = entriesCents - exitsCents. */
  netCents: number;
  /** Number of transactions that count (§3.13): golden 110. */
  consideredCount: number;
  /** Every row inside the period (including refunds/transfers): golden 126. */
  grossCount: number;
  excluded: RealizedExclusions;
  refunds: RealizedRefundSummary;
  /** Ids of transactions that enter the count (partial-refund purchases included). */
  consideredIds: string[];
  /** Ids of fully cancelled purchases (removed from exits and count). */
  annulledPurchaseIds: string[];
  /** Purchases with a partial refund: counted with netted amount. */
  partialRefundPurchaseIds: string[];
}

// ------------------------------------------------------------------ predicates

/** True when the row is a leg of an internal transfer (CDB, cash<->C6). */
export function isRealizedTransferLeg(
  transaction: Pick<RealizedTransaction, "transferId">,
): boolean {
  return transaction.transferId != null;
}

/** True when the row is a refund entry (never income, never counted). */
export function isRealizedRefund(
  transaction: Pick<RealizedTransaction, "isRefund">,
): boolean {
  return transaction.isRefund === true;
}

// ------------------------------------------------------------------ normalize

function pickString(
  row: RealizedTransactionRow,
  camelKey: "occurredOn" | "refundOfId" | "transferId",
  snakeKey: "occurred_on" | "refund_of_id" | "transfer_id",
): string | null | undefined {
  const camel = row[camelKey];
  if (camel !== undefined) return camel as string | null;
  return row[snakeKey] as string | null | undefined;
}

function pickNumber(
  row: RealizedTransactionRow,
  camelKey: "amountCents",
  snakeKey: "amount_cents",
): unknown {
  const camel = row[camelKey];
  if (camel !== undefined) return camel;
  return row[snakeKey];
}

function pickBoolean(
  row: RealizedTransactionRow,
  camelKey: "isRefund",
  snakeKey: "is_refund",
): unknown {
  const camel = row[camelKey];
  if (camel !== undefined) return camel;
  return row[snakeKey];
}

/**
 * Validates and normalizes input with the shared zod primitives. Rejects float
 * money, invalid ISO dates, unknown directions and refund+transfer rows.
 */
export function parseRealizedInput(input: RealizedInput): RealizedParsedInput {
  const period = RealizedPeriodSchema.parse({ from: input.from, to: input.to });
  const transactions = input.transactions.map((row) => {
    const normalized = {
      id: row.id,
      occurredOn: pickString(row, "occurredOn", "occurred_on"),
      direction: row.direction,
      amountCents: pickNumber(row, "amountCents", "amount_cents"),
      isRefund: pickBoolean(row, "isRefund", "is_refund") ?? false,
      refundOfId: pickString(row, "refundOfId", "refund_of_id") ?? null,
      transferId: pickString(row, "transferId", "transfer_id") ?? null,
    };
    return RealizedTransactionSchema.parse(normalized);
  });
  return { transactions, from: period.from, to: period.to };
}

// --------------------------------------------------------------------- totals

function sumCents(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Computes realized totals for `[from, to]` (inclusive).
 *
 * Exits are per-purchase: fully cancelled purchases contribute 0 and leave the
 * count; partially refunded ones contribute `amount - linkedRefunds` and stay
 * counted; all refund entries are excluded from both sides and from the count.
 */
export function computeRealized(input: RealizedInput): RealizedResult {
  const { transactions, from, to } = parseRealizedInput(input);
  const inPeriod = transactions.filter(
    (transaction) => transaction.occurredOn >= from && transaction.occurredOn <= to,
  );

  const transferLegs = inPeriod.filter(isRealizedTransferLeg);
  const nonTransfer = inPeriod.filter(
    (transaction) => !isRealizedTransferLeg(transaction),
  );
  const refundRows = nonTransfer.filter(isRealizedRefund);
  const ledgerRows = nonTransfer.filter((transaction) => !isRealizedRefund(transaction));

  const purchasesById = new Map<string, RealizedTransaction>();
  for (const transaction of ledgerRows) {
    if (transaction.direction === "out") {
      purchasesById.set(transaction.id, transaction);
    }
  }

  // Pairing/netting rules live in `refunds.ts` (single domain rule). Realized
  // only honors explicit `refundOfId` links already persisted.
  const ledgerIds = new Set(ledgerRows.map((transaction) => transaction.id));
  const refundsInScope = refundRows.filter(
    (refund) => refund.refundOfId != null && ledgerIds.has(refund.refundOfId),
  );
  const refundNet = computeRefundNet(
    [...ledgerRows, ...refundsInScope].map((transaction) => ({
      id: transaction.id,
      occurredOn: transaction.occurredOn,
      direction: transaction.direction,
      amountCents: transaction.amountCents,
      isRefund: transaction.isRefund,
      refundOfId: transaction.refundOfId,
      transferId: transaction.transferId,
    })),
    { autoPair: false },
  );
  const adjustmentsByPurchaseId = new Map(
    refundNet.purchases.map((purchase) => [purchase.purchaseId, purchase]),
  );

  const entriesCents = sumCents(
    ledgerRows
      .filter((transaction) => transaction.direction === "in")
      .map((transaction) => transaction.amountCents),
  );

  const consideredIds: string[] = [];
  const annulledPurchaseIds: string[] = [];
  const partialRefundPurchaseIds: string[] = [];
  let exitsCents = 0;

  for (const transaction of ledgerRows) {
    if (transaction.direction === "in") {
      consideredIds.push(transaction.id);
      continue;
    }
    if (!purchasesById.has(transaction.id)) continue;
    const adjustment = adjustmentsByPurchaseId.get(transaction.id);
    if (adjustment?.kind === "full") {
      annulledPurchaseIds.push(transaction.id);
      continue;
    }
    if (adjustment?.kind === "partial") {
      partialRefundPurchaseIds.push(transaction.id);
    }
    consideredIds.push(transaction.id);
    exitsCents += adjustment?.netExitCents ?? transaction.amountCents;
  }

  const totalRefundsCents = sumCents(refundRows.map((refund) => refund.amountCents));
  const pairedRefunds = refundRows.filter(
    (refund) => refund.refundOfId != null && ledgerIds.has(refund.refundOfId),
  );
  const pendingRefunds = refundRows.filter(
    (refund) => refund.refundOfId == null || !ledgerIds.has(refund.refundOfId),
  );
  const pairedCents = sumCents(pairedRefunds.map((refund) => refund.amountCents));
  const pendingCents = sumCents(pendingRefunds.map((refund) => refund.amountCents));
  const annulledPurchases = ledgerRows.filter(
    (transaction) =>
      transaction.direction === "out" && annulledPurchaseIds.includes(transaction.id),
  );

  return {
    from,
    to,
    entriesCents,
    exitsCents,
    netCents: entriesCents - exitsCents,
    consideredCount: consideredIds.length,
    grossCount: inPeriod.length,
    excluded: {
      transferLegsCount: transferLegs.length,
      refundsCount: refundRows.length,
      refundsCents: totalRefundsCents,
      annulledPurchasesCount: annulledPurchaseIds.length,
      annulledPurchasesCents: sumCents(
        annulledPurchases.map((transaction) => transaction.amountCents),
      ),
    },
    refunds: {
      totalCents: totalRefundsCents,
      pairedCount: pairedRefunds.length,
      pairedCents,
      pendingCount: pendingRefunds.length,
      pendingCents,
      pendingIds: pendingRefunds.map((refund) => refund.id),
    },
    consideredIds,
    annulledPurchaseIds,
    partialRefundPurchaseIds,
  };
}
