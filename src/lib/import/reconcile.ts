import type { ReconciledBill } from "./types";

/**
 * §3.14 — bill reconciliation on import.
 *
 * If an open `pagar` bill already has an equivalent `out` transaction in the
 * ledger (same amount, compatible date, matching text/category), the bill is
 * marked `pago` pointing at that transaction. It never creates a second
 * transaction and never guesses when the match is ambiguous.
 *
 * Matching rules (pure, unit-tested):
 *   - bill: kind `pagar`, status `aberto`, not already linked, has `dueOn`;
 *   - transaction: `out`, not linked to another bill, not a transfer leg,
 *     not a refund;
 *   - amount: exact bills require the same cents; estimate/range bills accept
 *     anything inside [amountMinCents, amountMaxCents];
 *   - date: transaction within ±3 days of the bill's due date;
 *   - text: a meaningful token (>= 4 chars) of the bill id/description matches
 *     a token of the transaction description or category name (exact, or
 *     5-char stem — `galinhas` ↔ `galinheiro`).
 */

export const RECONCILE_DATE_WINDOW_DAYS = 3;

const MIN_TOKEN_LENGTH = 4;
const STEM_LENGTH = 5;

export interface ReconcileBill {
  id: string;
  description: string;
  kind: "pagar" | "receber";
  amountMinCents: number;
  amountMaxCents: number;
  precision: "exact" | "estimate" | "range";
  dueOn: string | null;
  status: string;
  paidTransactionId: string | null;
}

export interface ReconcileTransaction {
  id: string;
  occurredOn: string;
  direction: "in" | "out";
  amountCents: number;
  description: string;
  categoryName: string | null;
  transferId?: string | null;
  isRefund?: boolean;
}

export interface ReconcileMatch {
  bill: ReconcileBill;
  transaction: ReconcileTransaction;
}

export interface ReconcilePlan {
  matches: ReconcileMatch[];
  ambiguous: { billId: string; candidateIds: string[] }[];
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function tokens(value: string | null | undefined): string[] {
  if (!value) return [];
  return normalize(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= MIN_TOKEN_LENGTH);
}

function tokenMatches(a: string, b: string): boolean {
  if (a === b) return true;
  return (
    a.length >= STEM_LENGTH &&
    b.length >= STEM_LENGTH &&
    a.slice(0, STEM_LENGTH) === b.slice(0, STEM_LENGTH)
  );
}

function textCompatible(bill: ReconcileBill, transaction: ReconcileTransaction): boolean {
  const billTokens = [...tokens(bill.id), ...tokens(bill.description)];
  const txTokens = [
    ...tokens(transaction.description),
    ...tokens(transaction.categoryName),
  ];
  if (billTokens.length === 0 || txTokens.length === 0) return false;
  return billTokens.some((billToken) =>
    txTokens.some((txToken) => tokenMatches(billToken, txToken)),
  );
}

function parseIsoDay(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) ? null : time;
}

function daysApart(a: string, b: string): number | null {
  const first = parseIsoDay(a);
  const second = parseIsoDay(b);
  if (first === null || second === null) return null;
  return Math.abs(first - second) / 86_400_000;
}

function amountCompatible(bill: ReconcileBill, cents: number): boolean {
  if (bill.precision === "exact") return cents === bill.amountMinCents;
  return cents >= bill.amountMinCents && cents <= bill.amountMaxCents;
}

function candidatesFor(
  bill: ReconcileBill,
  transactions: readonly ReconcileTransaction[],
  takenTransactionIds: ReadonlySet<string>,
): ReconcileTransaction[] {
  if (bill.kind !== "pagar") return [];
  if (bill.status !== "aberto") return [];
  if (bill.paidTransactionId !== null) return [];
  if (bill.dueOn === null) return [];

  return transactions.filter((transaction) => {
    if (transaction.direction !== "out") return false;
    if (transaction.transferId) return false;
    if (transaction.isRefund) return false;
    if (takenTransactionIds.has(transaction.id)) return false;
    if (!amountCompatible(bill, transaction.amountCents)) return false;
    const distance = daysApart(transaction.occurredOn, bill.dueOn as string);
    if (distance === null || distance > RECONCILE_DATE_WINDOW_DAYS) return false;
    return textCompatible(bill, transaction);
  });
}

/**
 * Computes which open bills can be reconciled with an existing transaction.
 * Each transaction can pay at most one bill; ambiguous bills (>1 candidate)
 * are reported and left untouched.
 */
export function planBillReconciliation(
  bills: readonly ReconcileBill[],
  transactions: readonly ReconcileTransaction[],
): ReconcilePlan {
  const taken = new Set<string>();
  for (const bill of bills) {
    if (bill.paidTransactionId) taken.add(bill.paidTransactionId);
  }

  const matches: ReconcileMatch[] = [];
  const ambiguous: { billId: string; candidateIds: string[] }[] = [];

  for (const bill of bills) {
    const candidates = candidatesFor(bill, transactions, taken);
    if (candidates.length === 0) continue;
    if (candidates.length > 1) {
      ambiguous.push({
        billId: bill.id,
        candidateIds: candidates.map((candidate) => candidate.id),
      });
      continue;
    }
    const match = candidates[0] as ReconcileTransaction;
    taken.add(match.id);
    matches.push({ bill, transaction: match });
  }

  return { matches, ambiguous };
}

export function toReconciledBill(match: ReconcileMatch): ReconciledBill {
  return {
    id: match.bill.id,
    description: match.bill.description,
    paidTransactionId: match.transaction.id,
  };
}
