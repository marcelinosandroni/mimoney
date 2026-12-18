/**
 * Display formatting for money and dates (pt-BR).
 *
 * Money arrives everywhere as integer cents and leaves only at the edge — this
 * module is that edge. It never computes business rules: no sums, no netting,
 * no rounding decisions. `cents / 100` exists only to feed `Intl.NumberFormat`;
 * the value is already a safe integer in cents from `lib/domain/*`.
 */

const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const PERCENT = new Intl.NumberFormat("pt-BR", {
  style: "percent",
  maximumFractionDigits: 0,
});

function assertCents(cents: number, label: string): void {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`${label} must be an integer amount in cents, got ${cents}`);
  }
}

/** "R$ 1.892,56" — pt-BR currency from integer cents. */
export function formatCents(cents: number): string {
  assertCents(cents, "amount");
  // Intl uses U+00A0 between symbol and number; normalize so text searches and
  // copy/paste see a plain space.
  return BRL.format(cents / 100).replace(/\u00a0/g, " ");
}

/** "R$ 60,00 – R$ 100,00" for ranged bills, or a single amount when equal. */
export function formatCentsRange(minCents: number, maxCents: number): string {
  assertCents(minCents, "amountMin");
  assertCents(maxCents, "amountMax");
  if (minCents === maxCents) return formatCents(minCents);
  return `${formatCents(minCents)} – ${formatCents(maxCents)}`;
}

/** 0..1 fraction as pt-BR percent, e.g. "23%". */
export function formatShare(fraction: number): string {
  if (!Number.isFinite(fraction) || fraction < 0) {
    throw new RangeError(`share must be a non-negative finite number, got ${fraction}`);
  }
  return PERCENT.format(fraction).replace(/\u00a0/g, " ");
}

/** "2026-12-18" → "18/12" (no timezone math; pure string slicing). */
export function formatIsoDateShort(isoDate: string): string {
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;
}

/** "2026-12-18" → "18/12/2026". */
export function formatIsoDate(isoDate: string): string {
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}/${isoDate.slice(0, 4)}`;
}

/** "presente_natal_familia" → "Presente natal familia" (display only). */
export function formatCategoryLabel(name: string): string {
  const cleaned = name.replace(/_/g, " ").trim();
  if (!cleaned) return name;
  return `${cleaned.charAt(0).toLocaleUpperCase("pt-BR")}${cleaned.slice(1)}`;
}

/** "2026-11-30" .. "2026-12-18" → "30/11–18/12". */
export function formatPeriodLabel(from: string, to: string): string {
  return `${formatIsoDateShort(from)}–${formatIsoDateShort(to)}`;
}
