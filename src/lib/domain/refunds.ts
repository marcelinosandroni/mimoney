/**
 * Refunds domain (TASK-1.6) — pairing (`refund_of_id`), paired netting and
 * pending refunds.
 *
 * Pure module: no I/O, no framework imports. Money is integer cents (`number`,
 * safe integers) matching `schemas.ts`; floats are rejected, never rounded.
 *
 * Rules (plan §3 rules 1, 12, 13):
 *   - A refund (`isRefund = true`) is NEVER income: it always leaves entries.
 *   - A refund only acts on exits through pairing with its purchase
 *     (`refundOfId` -> purchase id). Paired refunds leave BOTH sides:
 *       * full cancellation (`sum linked refunds >= purchase amount`): the
 *         purchase leaves exits and the considered count;
 *       * partial refund: purchase stays counted with netted exit value
 *         (`purchase - linkedRefunds`).
 *   - A refund with no purchase in the period (e.g. Beach Class 180,00) stays
 *     pending: it leaves entries only and stays visible in `pendingIds`.
 *   - Golden window 30/11–18/12: refunds total 609,45; paired 429,45 leaves
 *     entries and exits; 180,00 pending leaves entries only.
 *
 * Pairing (`pairRefunds`) is deterministic and framework-free so the import
 * pipeline and tests share the exact same rule:
 *   1. explicit `refundOfId` wins when it points at a valid purchase;
 *   2. exact amount match against an unused purchase (same day preferred,
 *      then nearest purchase date);
 *   3. partial refund match against a larger unused purchase dated on/before
 *      the refund (within `maxDays`), requiring compatibility: same category,
 *      the refund text naming the purchase category/counterparty, or a shared
 *      significant description token.
 */

import { z } from "zod";
import { Direction, Id, IsoDate, PositiveMoneyCents } from "./schemas";

// ------------------------------------------------------------------- schemas

/** Normalized refund ledger transaction. */
export const RefundLedgerTransactionSchema = z
  .object({
    id: Id,
    occurredOn: IsoDate,
    direction: Direction,
    amountCents: PositiveMoneyCents,
    isRefund: z.boolean().default(false),
    refundOfId: Id.nullish(),
    transferId: Id.nullish(),
    category: z.string().nullish(),
    description: z.string().nullish(),
    detail: z.string().nullish(),
    counterparty: z.string().nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.isRefund && value.transferId != null) {
      ctx.addIssue({
        code: "custom",
        path: ["isRefund"],
        message: "transfer legs cannot be refunds",
      });
    }
    if (value.isRefund && value.direction !== "in") {
      ctx.addIssue({
        code: "custom",
        path: ["direction"],
        message: "refunds are entries (direction must be 'in')",
      });
    }
  });
export type RefundLedgerTransaction = z.infer<typeof RefundLedgerTransactionSchema>;

/** Raw row accepted from persistence (camelCase domain or snake_case db row). */
export interface RefundLedgerRow {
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
  category?: string | null;
  categoria?: string | null;
  description?: string | null;
  descricao?: string | null;
  estabelecimento?: string | null;
  detail?: string | null;
  detalhe?: string | null;
  [key: string]: unknown;
}

function pick(row: RefundLedgerRow, camelKey: string, snakeKey: string): unknown {
  const camel = row[camelKey];
  if (camel !== undefined) return camel;
  return row[snakeKey];
}

/** Validates and normalizes raw rows (camelCase or snake_case) into domain rows. */
export function parseRefundLedger(
  rows: readonly RefundLedgerRow[],
): RefundLedgerTransaction[] {
  return rows.map((row) =>
    RefundLedgerTransactionSchema.parse({
      id: row.id,
      occurredOn: pick(row, "occurredOn", "occurred_on"),
      direction: row.direction,
      amountCents: pick(row, "amountCents", "amount_cents"),
      isRefund: pick(row, "isRefund", "is_refund") ?? false,
      refundOfId: pick(row, "refundOfId", "refund_of_id") ?? null,
      transferId: pick(row, "transferId", "transfer_id") ?? null,
      category: pick(row, "category", "categoria") ?? null,
      description: pick(row, "description", "descricao") ?? null,
      detail: pick(row, "detail", "detalhe") ?? null,
      counterparty: pick(row, "counterparty", "estabelecimento") ?? null,
    }),
  );
}

// ------------------------------------------------------------------ helpers

function toLedger(
  input: readonly (RefundLedgerTransaction | RefundLedgerRow)[],
): RefundLedgerTransaction[] {
  return parseRefundLedger(input as readonly RefundLedgerRow[]);
}

/** True when the row can receive a refund (purchase): out, non-refund, non-transfer. */
export function isRefundablePurchase(
  transaction: Pick<RefundLedgerTransaction, "direction" | "isRefund" | "transferId">,
): boolean {
  return (
    transaction.direction === "out" &&
    transaction.isRefund !== true &&
    transaction.transferId == null
  );
}

/** True when the row is a refund entry (`isRefund = true`, never income). */
export function isRefundEntry(
  transaction: Pick<RefundLedgerTransaction, "isRefund">,
): boolean {
  return transaction.isRefund === true;
}

function dayNumber(isoDate: string): number {
  const [year, month, day] = isoDate.split("-").map(Number);
  return Math.floor(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) / 86_400_000);
}

function daysBetween(a: string, b: string): number {
  return Math.abs(dayNumber(a) - dayNumber(b));
}

const TOKEN_STOPWORDS = new Set([
  "pagamento",
  "cancelado",
  "cancelada",
  "estorno",
  "compra",
  "compras",
  "valor",
  "total",
  "conta",
  "contas",
  "falta",
  "virada",
  "mensal",
  "parcela",
  "seguro",
  "dinheiro",
]);

function significantTokens(text: string): string[] {
  return text
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length >= 5 && !TOKEN_STOPWORDS.has(token));
}

function refundSearchText(refund: RefundLedgerTransaction): string {
  return [refund.category, refund.description, refund.detail, refund.counterparty]
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Compatibility score for a partial refund against a larger purchase, or 0
 * when incompatible. Requires a positive signal: same category, refund text
 * naming the purchase category, or a shared significant token.
 */
function partialCompatibilityScore(
  refund: RefundLedgerTransaction,
  purchase: RefundLedgerTransaction,
  days: number,
): number {
  const refundText = refundSearchText(refund);
  const refundTokens = new Set(
    significantTokens(
      [refund.description, refund.detail, refund.counterparty]
        .filter((part): part is string => Boolean(part))
        .join(" "),
    ),
  );
  const purchaseTokens = new Set([
    ...significantTokens(
      [purchase.description, purchase.counterparty]
        .filter((part): part is string => Boolean(part))
        .join(" "),
    ),
    ...significantTokens(purchase.id.replace(/[:_-]+/g, " ")),
  ]);

  let score = 0;
  const purchaseCategory = purchase.category?.toLocaleLowerCase("pt-BR") ?? "";
  if (purchaseCategory.length > 0) {
    if (refund.category?.toLocaleLowerCase("pt-BR") === purchaseCategory) {
      score += 4;
    }
    if (refundText.includes(purchaseCategory)) {
      score += 4;
    }
  }
  let sharedTokens = 0;
  for (const token of refundTokens) {
    if (purchaseTokens.has(token)) sharedTokens += 1;
  }
  if (sharedTokens > 0) score += 2 + sharedTokens * 2;

  if (score === 0) return 0;
  if (days === 0) score += 2;
  else score += Math.max(1, 7 - days);
  return score;
}

// ------------------------------------------------------------------ pairing

export interface RefundPairingOptions {
  /** Max days between purchase and partial refund (default 7). */
  maxDays?: number;
}

export interface RefundPair {
  refundId: string;
  purchaseId: string;
  refundCents: number;
  purchaseCents: number;
  kind: "full" | "partial";
  /** Resolved by explicit `refundOfId` or by this module. */
  source: "explicit" | "auto";
}

export interface RefundPairingResult {
  pairs: RefundPair[];
  unpairedRefundIds: string[];
  unpairedPurchaseIds: string[];
  totalCents: number;
  pairedCents: number;
  pendingCents: number;
}

interface WorkingPair {
  refund: RefundLedgerTransaction;
  purchase: RefundLedgerTransaction;
  source: "explicit" | "auto";
}

/**
 * Pairs refund entries with purchases inside the given ledger slice.
 * Pure and deterministic: same input -> same pairs, in input order.
 */
export function pairRefunds(
  input: readonly (RefundLedgerTransaction | RefundLedgerRow)[],
  options: RefundPairingOptions = {},
): RefundPairingResult {
  const maxDays = options.maxDays ?? 7;
  const transactions = toLedger(input);
  const purchases = transactions.filter(isRefundablePurchase);
  const refunds = transactions.filter(isRefundEntry);
  const purchaseById = new Map(purchases.map((purchase) => [purchase.id, purchase]));
  const usedPurchases = new Set<string>();
  const usedRefunds = new Set<string>();
  const working: WorkingPair[] = [];

  // 1) explicit links win
  for (const refund of refunds) {
    const target =
      refund.refundOfId != null ? purchaseById.get(refund.refundOfId) : undefined;
    if (!target || usedPurchases.has(target.id)) continue;
    working.push({ refund, purchase: target, source: "explicit" });
    usedRefunds.add(refund.id);
    usedPurchases.add(target.id);
  }

  // 2) exact amount matches, same day preferred then nearest date
  const pendingRefunds = refunds.filter((refund) => !usedRefunds.has(refund.id));
  for (const refund of pendingRefunds) {
    const candidates = purchases
      .filter((purchase) => !usedPurchases.has(purchase.id))
      .filter((purchase) => purchase.amountCents === refund.amountCents)
      .sort((a, b) => {
        const distance =
          daysBetween(a.occurredOn, refund.occurredOn) -
          daysBetween(b.occurredOn, refund.occurredOn);
        if (distance !== 0) return distance;
        if (a.occurredOn !== b.occurredOn) return a.occurredOn < b.occurredOn ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    const match = candidates[0];
    if (!match) continue;
    working.push({ refund, purchase: match, source: "auto" });
    usedRefunds.add(refund.id);
    usedPurchases.add(match.id);
  }

  // 3) partial refunds: larger purchase dated on/before refund, compatible
  for (const refund of refunds) {
    if (usedRefunds.has(refund.id)) continue;
    const candidates = purchases
      .filter((purchase) => !usedPurchases.has(purchase.id))
      .filter((purchase) => purchase.amountCents > refund.amountCents)
      .filter((purchase) => purchase.occurredOn <= refund.occurredOn)
      .map((purchase) => {
        const days = daysBetween(purchase.occurredOn, refund.occurredOn);
        const score =
          days <= maxDays ? partialCompatibilityScore(refund, purchase, days) : 0;
        return { purchase, days, score };
      })
      .filter((candidate) => candidate.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.days !== b.days) return a.days - b.days;
        return a.purchase.id < b.purchase.id ? -1 : a.purchase.id > b.purchase.id ? 1 : 0;
      });
    const match = candidates[0];
    if (!match) continue;
    working.push({ refund, purchase: match.purchase, source: "auto" });
    usedRefunds.add(refund.id);
    usedPurchases.add(match.purchase.id);
  }

  // Aggregate per purchase (explicit links may stack multiple refunds)
  const refundedByPurchase = new Map<string, number>();
  for (const pair of working) {
    refundedByPurchase.set(
      pair.purchase.id,
      (refundedByPurchase.get(pair.purchase.id) ?? 0) + pair.refund.amountCents,
    );
  }

  const pairs: RefundPair[] = working
    .map((pair) => ({
      refundId: pair.refund.id,
      purchaseId: pair.purchase.id,
      refundCents: pair.refund.amountCents,
      purchaseCents: pair.purchase.amountCents,
      kind:
        (refundedByPurchase.get(pair.purchase.id) ?? 0) >= pair.purchase.amountCents
          ? ("full" as const)
          : ("partial" as const),
      source: pair.source,
    }))
    .sort((a, b) => {
      if (a.refundId === b.refundId) return 0;
      const refundOrder = refunds.findIndex((refund) => refund.id === a.refundId);
      const otherOrder = refunds.findIndex((refund) => refund.id === b.refundId);
      return refundOrder - otherOrder;
    });

  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const totalCents = sum(refunds.map((refund) => refund.amountCents));
  const pairedCents = sum(pairs.map((pair) => pair.refundCents));
  return {
    pairs,
    unpairedRefundIds: refunds
      .filter((refund) => !usedRefunds.has(refund.id))
      .map((refund) => refund.id),
    unpairedPurchaseIds: purchases
      .filter((purchase) => !usedPurchases.has(purchase.id))
      .map((purchase) => purchase.id),
    totalCents,
    pairedCents,
    pendingCents: totalCents - pairedCents,
  };
}

// --------------------------------------------------------------- adjustments

export interface RefundAdjustmentOptions extends RefundPairingOptions {
  /**
   * When true, refunds without `refundOfId` are paired by `pairRefunds` before
   * netting (import pipeline). When false, only explicit `refundOfId` acts
   * (realized totals over persisted rows).
   */
  autoPair?: boolean;
}

export interface PurchaseRefundAdjustment {
  purchaseId: string;
  purchaseCents: number;
  refundedCents: number;
  /** Amount removed from exits: min(refunded, purchase) — full cancels all. */
  reductionCents: number;
  /** Exit value kept after refunds (`purchase - reduction`). */
  netExitCents: number;
  kind: "full" | "partial";
}

export interface RefundNetResult {
  totalCount: number;
  totalCents: number;
  pairedCount: number;
  pairedCents: number;
  pendingCount: number;
  pendingCents: number;
  pendingIds: string[];
  /** Always the full refund sum: refunds are never entries. */
  entriesReductionCents: number;
  /** How much leaves exits through pairing (golden: 429,45). */
  exitsReductionCents: number;
  /** Delta to realized net = exitsReduction - entriesReduction. */
  netDeltaCents: number;
  purchases: PurchaseRefundAdjustment[];
  annulledPurchaseIds: string[];
  partialRefundPurchaseIds: string[];
  pairs: RefundPair[];
}

/**
 * Computes refund effects on entries/exits for a ledger slice: paired refunds
 * leave both sides, pending refunds leave entries only.
 */
export function computeRefundNet(
  input: readonly (RefundLedgerTransaction | RefundLedgerRow)[],
  options: RefundAdjustmentOptions = {},
): RefundNetResult {
  const transactions = toLedger(input);
  const purchases = transactions.filter(isRefundablePurchase);
  const refunds = transactions.filter(isRefundEntry);
  const purchaseById = new Map(purchases.map((purchase) => [purchase.id, purchase]));

  const autoByRefund = new Map<string, RefundPair>();
  if (options.autoPair) {
    const pairing = pairRefunds(transactions, options);
    for (const pair of pairing.pairs) autoByRefund.set(pair.refundId, pair);
  }

  interface Link {
    refund: RefundLedgerTransaction;
    purchase: RefundLedgerTransaction;
    source: "explicit" | "auto";
  }
  const links: Link[] = [];
  const linkedRefundIds = new Set<string>();
  for (const refund of refunds) {
    const auto = autoByRefund.get(refund.id);
    const explicitTarget =
      refund.refundOfId != null ? purchaseById.get(refund.refundOfId) : undefined;
    const target =
      explicitTarget ?? (auto ? purchaseById.get(auto.purchaseId) : undefined);
    if (!target) continue;
    links.push({
      refund,
      purchase: target,
      source: explicitTarget ? "explicit" : "auto",
    });
    linkedRefundIds.add(refund.id);
  }

  const refundedByPurchase = new Map<string, number>();
  for (const link of links) {
    refundedByPurchase.set(
      link.purchase.id,
      (refundedByPurchase.get(link.purchase.id) ?? 0) + link.refund.amountCents,
    );
  }

  const pairs: RefundPair[] = links.map((link) => {
    const refundedCents =
      refundedByPurchase.get(link.purchase.id) ?? link.refund.amountCents;
    return {
      refundId: link.refund.id,
      purchaseId: link.purchase.id,
      refundCents: link.refund.amountCents,
      purchaseCents: link.purchase.amountCents,
      kind: isPurchaseFullyRefunded(link.purchase.amountCents, refundedCents)
        ? ("full" as const)
        : ("partial" as const),
      source: link.source,
    };
  });

  const purchaseAdjustments: PurchaseRefundAdjustment[] = [];
  for (const purchase of purchases) {
    const refundedCents = refundedByPurchase.get(purchase.id);
    if (!refundedCents) continue;
    const reductionCents = Math.min(refundedCents, purchase.amountCents);
    const kind = isPurchaseFullyRefunded(purchase.amountCents, refundedCents)
      ? ("full" as const)
      : ("partial" as const);
    purchaseAdjustments.push({
      purchaseId: purchase.id,
      purchaseCents: purchase.amountCents,
      refundedCents,
      reductionCents,
      netExitCents: purchase.amountCents - reductionCents,
      kind,
    });
  }

  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const totalCents = sum(refunds.map((refund) => refund.amountCents));
  const pairedCents = sum(links.map((link) => link.refund.amountCents));
  const pendingRefunds = refunds.filter((refund) => !linkedRefundIds.has(refund.id));
  const pendingCents = sum(pendingRefunds.map((refund) => refund.amountCents));
  const exitsReductionCents = sum(
    purchaseAdjustments.map((purchase) => purchase.reductionCents),
  );

  return {
    totalCount: refunds.length,
    totalCents,
    pairedCount: links.length,
    pairedCents,
    pendingCount: pendingRefunds.length,
    pendingCents,
    pendingIds: pendingRefunds.map((refund) => refund.id),
    entriesReductionCents: totalCents,
    exitsReductionCents,
    netDeltaCents: exitsReductionCents - totalCents,
    purchases: purchaseAdjustments,
    annulledPurchaseIds: purchaseAdjustments
      .filter((purchase) => purchase.kind === "full")
      .map((purchase) => purchase.purchaseId),
    partialRefundPurchaseIds: purchaseAdjustments
      .filter((purchase) => purchase.kind === "partial")
      .map((purchase) => purchase.purchaseId),
    pairs,
  };
}

// ------------------------------------------------------- TASK-1.6 helper API

/** Pairs refunds <-> purchases (explicit `refundOfId`, then exact-amount auto). */
export const findRefundPairs: typeof pairRefunds = pairRefunds;

/** True when linked refunds cover the whole purchase (compra anulada). */
export function isPurchaseFullyRefunded(
  purchaseCents: number,
  refundedCents: number,
): boolean {
  return purchaseCents > 0 && refundedCents >= purchaseCents;
}

/** Net refund effect on entries/exits/count (alias of `computeRefundNet`). */
export const netRefundAdjustments: typeof computeRefundNet = computeRefundNet;
