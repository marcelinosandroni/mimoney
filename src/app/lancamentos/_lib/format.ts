/**
 * Local display/parse helpers for `/lancamentos` (pt-BR).
 *
 * Money is always integer cents in the app and in the database; this module is
 * the edge where cents become `R$ 1.234,56` and where the form's text input
 * becomes integer cents again. No business rules live here.
 */

const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function assertCents(cents: number, label: string): void {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`${label} must be an integer amount in cents, got ${cents}`);
  }
}

/** "R$ 1.234,56" from integer cents. */
export function formatCents(cents: number): string {
  assertCents(cents, "amount");
  return BRL.format(cents / 100).replace(/\u00a0/g, " ");
}

/** "+ R$ 10,00" / "- R$ 10,00" for the direction column. */
export function formatSignedCents(direction: "in" | "out", cents: number): string {
  const sign = direction === "out" ? "-" : "+";
  return `${sign} ${formatCents(cents)}`;
}

/** "2026-12-18" → "18/12/2026" (pure string slicing, no timezone math). */
export function formatDate(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}/${isoDate.slice(0, 4)}`;
}

/** "2026-12-18" → "18/12". */
export function formatDateShort(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;
}

/** Integer cents → editable input value ("1234,56"). */
export function centsToInput(cents: number): string {
  assertCents(cents, "amount");
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${whole},${frac}`;
}

/**
 * Parses a pt-BR money input into integer cents. Accepts:
 *   "1.234,56" · "1234,56" · "1234.56" · "1234" · "R$ 12,50"
 * Returns `null` for anything else (negative, more than 2 decimals, letters).
 */
export function parseBrlToCents(input: string): number | null {
  let value = input
    .trim()
    .replace(/^R\$\s*/i, "")
    .trim();
  if (value.length === 0) return null;
  if (!/^[\d.,]+$/.test(value)) return null;

  const lastComma = value.lastIndexOf(",");
  const lastDot = value.lastIndexOf(".");

  if (lastComma > lastDot) {
    // pt-BR: dots are thousands separators, comma is the decimal mark.
    if ((value.match(/,/g) ?? []).length > 1) return null;
    value = value.replace(/\./g, "").replace(",", ".");
  } else if (lastDot > lastComma) {
    if ((value.match(/\./g) ?? []).length > 1) {
      // "1.234.567" only makes sense as thousands.
      if (!/^\d{1,3}(\.\d{3})+$/.test(value)) return null;
      value = value.replace(/\./g, "");
    } else if (/^\d{1,3}(\.\d{3})$/.test(value)) {
      // "1.234" is one thousand two hundred thirty-four, not 1.234 cents.
      value = value.replace(/\./g, "");
    }
  }

  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;

  const [whole = "0", frac = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return cents;
}

/** Today's calendar day in America/Sao_Paulo (`YYYY-MM-DD`). */
export function todayIsoDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
