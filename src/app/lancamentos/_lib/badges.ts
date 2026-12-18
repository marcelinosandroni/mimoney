/**
 * Pure badge derivation for `/lancamentos` (TASK-2.6).
 *
 * Visual-only layer: never mutates rows and never computes totals. It reuses
 * `computeRefundNet` from `lib/domain/refunds` (explicit `refund_of_id` links,
 * same netting rules the realized KPIs use) so the badges match the numbers on
 * the dashboard.
 *
 * - paired refund -> "estorno (pareado)" + reference to the purchase;
 * - purchase with linked refunds -> "estorno de <descrição> dd/mm" per refund,
 *   and "anulada" + net zero when fully refunded;
 * - refund without a purchase in the ledger -> "estorno sem par";
 * - transfer legs -> "transferência" + "fora dos KPIs" + counterpart link.
 */

import { computeRefundNet } from "@/lib/domain/refunds";
import { formatDateShort } from "./format";

export const REFUND_PAIRED_LABEL = "estorno (pareado)";
export const REFUND_UNPAIRED_LABEL = "estorno sem par";
export const ANNULLED_LABEL = "anulada";
export const TRANSFER_LABEL = "transferência";
export const TRANSFER_KPI_NOTE = "fora dos KPIs";

/** Minimal row shape used for pairing (structural subset of `LancamentoRow`). */
export interface BadgeRow {
  id: string;
  occurredOn: string;
  direction: "in" | "out";
  amountCents: number;
  description: string;
  detail: string | null;
  categoryId: string | null;
  isRefund: boolean;
  refundOfId: string | null;
  transferId: string | null;
}

export interface BadgeReference {
  id: string;
  description: string;
  /** `dd/mm` of the referenced row. */
  dateLabel: string;
  /** Ready-to-render badge text (pt-BR). */
  label: string;
}

export interface LancamentoBadgeInfo {
  /** Row is a refund entry. */
  isRefund: boolean;
  /** Refund row linked to a purchase. */
  refundPaired: boolean;
  /** Refund row main badge: "estorno (pareado)" | "estorno sem par". */
  refundLabel: string | null;
  /** Refund row reference to the purchase it reverses. */
  refundPurchase: BadgeReference | null;
  /** Purchase row: one reference per linked refund ("estorno de <desc> dd/mm"). */
  purchaseRefundRefs: BadgeReference[];
  /** Purchase fully cancelled by linked refunds (visual only). */
  annulled: boolean;
  annulledLabel: string | null;
  /** Net exit after refunds; `null` when no refund links touch the row. */
  netCents: number | null;
  /** Row is a leg of an internal transfer. */
  isTransfer: boolean;
  transferLabel: string | null;
  /** Note clarifying transfer legs stay out of realized KPIs. */
  transferKpiNote: string | null;
  /** Other leg of the same transfer, when present in the ledger. */
  transferCounterpart: BadgeReference | null;
}

function emptyInfo(row: BadgeRow): LancamentoBadgeInfo {
  return {
    isRefund: row.isRefund,
    refundPaired: false,
    refundLabel: null,
    refundPurchase: null,
    purchaseRefundRefs: [],
    annulled: false,
    annulledLabel: null,
    netCents: null,
    isTransfer: row.transferId !== null,
    transferLabel: row.transferId !== null ? TRANSFER_LABEL : null,
    transferKpiNote: row.transferId !== null ? TRANSFER_KPI_NOTE : null,
    transferCounterpart: null,
  };
}

function shortDate(isoDate: string): string {
  return formatDateShort(isoDate);
}

/**
 * Derives badge state for every row in `visibleRows`, using `ledger` (the full
 * ledger slice) to resolve pairs/counterparts that sit on another page.
 * Deterministic and side-effect free.
 */
export function deriveLancamentoBadges(
  visibleRows: readonly BadgeRow[],
  ledger: readonly BadgeRow[] = visibleRows,
): Map<string, LancamentoBadgeInfo> {
  const ledgerById = new Map(ledger.map((row) => [row.id, row]));

  const refundNet = computeRefundNet(
    ledger.map((row) => ({
      id: row.id,
      occurredOn: row.occurredOn,
      direction: row.direction,
      amountCents: row.amountCents,
      isRefund: row.isRefund,
      refundOfId: row.refundOfId,
      transferId: row.transferId,
      category: row.categoryId,
      description: row.description,
      detail: row.detail,
    })),
    { autoPair: false },
  );

  const pairByRefundId = new Map(
    refundNet.pairs.map((pair) => [pair.refundId, pair] as const),
  );
  const adjustmentByPurchaseId = new Map(
    refundNet.purchases.map((purchase) => [purchase.purchaseId, purchase] as const),
  );

  const refundsByPurchaseId = new Map<string, string[]>();
  for (const pair of refundNet.pairs) {
    const list = refundsByPurchaseId.get(pair.purchaseId) ?? [];
    list.push(pair.refundId);
    refundsByPurchaseId.set(pair.purchaseId, list);
  }

  const transferLegsByTransferId = new Map<string, BadgeRow[]>();
  for (const row of ledger) {
    if (row.transferId === null) continue;
    const list = transferLegsByTransferId.get(row.transferId) ?? [];
    list.push(row);
    transferLegsByTransferId.set(row.transferId, list);
  }

  const result = new Map<string, LancamentoBadgeInfo>();

  for (const row of visibleRows) {
    const info = emptyInfo(row);

    if (row.isRefund) {
      const pair = pairByRefundId.get(row.id);
      const purchase = pair ? ledgerById.get(pair.purchaseId) : undefined;
      info.refundPaired = pair !== undefined && purchase !== undefined;
      info.refundLabel = info.refundPaired ? REFUND_PAIRED_LABEL : REFUND_UNPAIRED_LABEL;
      if (pair && purchase) {
        const dateLabel = shortDate(purchase.occurredOn);
        info.refundPurchase = {
          id: purchase.id,
          description: purchase.description,
          dateLabel,
          label: `compra: ${purchase.description} ${dateLabel}`,
        };
      }
    }

    const adjustment = adjustmentByPurchaseId.get(row.id);
    if (adjustment) {
      const refundIds = refundsByPurchaseId.get(row.id) ?? [];
      info.purchaseRefundRefs = refundIds
        .map((refundId) => ledgerById.get(refundId))
        .filter((refund): refund is BadgeRow => refund !== undefined)
        .map((refund) => {
          const dateLabel = shortDate(refund.occurredOn);
          return {
            id: refund.id,
            description: refund.description,
            dateLabel,
            label: `estorno de ${refund.description} ${dateLabel}`,
          };
        });
      info.netCents = adjustment.netExitCents;
      info.annulled = adjustment.kind === "full";
      info.annulledLabel = info.annulled ? ANNULLED_LABEL : null;
    }

    if (row.transferId !== null) {
      const legs = transferLegsByTransferId.get(row.transferId) ?? [];
      const counterpart =
        legs.find((leg) => leg.id !== row.id && leg.direction !== row.direction) ??
        legs.find((leg) => leg.id !== row.id);
      if (counterpart) {
        const dateLabel = shortDate(counterpart.occurredOn);
        info.transferCounterpart = {
          id: counterpart.id,
          description: counterpart.description,
          dateLabel,
          label: `par: ${counterpart.description} ${dateLabel}`,
        };
      }
    }

    result.set(row.id, info);
  }

  return result;
}
