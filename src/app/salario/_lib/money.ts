/**
 * Local display/parse helpers for `/salario` (pt-BR).
 *
 * Money is always integer cents in the app and in the database; this module is
 * the edge where cents become `R$ 1.234,56` and where the form's text input
 * becomes integer cents again. No business rules live here — `computePayroll`
 * in `lib/domain/payroll.ts` owns the math.
 */

export { formatCents, formatIsoDate } from "@/lib/format/currency";

function assertCents(cents: number, label: string): void {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`${label} must be an integer amount in cents, got ${cents}`);
  }
}

/** Integer cents → editable input value ("1234,56"). */
export function centsToInput(cents: number): string {
  assertCents(cents, "amount");
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${whole},${frac}`;
}

function normalizeBRLInput(input: string): string | null {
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
      if (!/^\d{1,3}(\.\d{3})+$/.test(value)) return null;
      value = value.replace(/\./g, "");
    } else if (/^\d{1,3}(\.\d{3})$/.test(value)) {
      // "1.234" is one thousand two hundred thirty-four, not 1.234 cents.
      value = value.replace(/\./g, "");
    }
  }

  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  return value;
}

function toCents(normalized: string): number | null {
  const [whole = "0", frac = ""] = normalized.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

/**
 * Parses a pt-BR money input into integer cents. Accepts:
 *   "1.234,56" · "1234,56" · "1234.56" · "1234" · "R$ 12,50"
 * Returns `null` for negative, >2 decimals, letters or zero.
 */
export function parseBrlToCents(input: string): number | null {
  const normalized = normalizeBRLInput(input);
  if (normalized === null) return null;
  const cents = toCents(normalized);
  if (cents === null || cents <= 0) return null;
  return cents;
}

/**
 * Like `parseBrlToCents`, but zero is a valid discount (saúde/dental
 * "0,00"). Empty input returns `null` and the caller decides the fallback.
 */
export function parseNonNegativeBrlToCents(input: string): number | null {
  const normalized = normalizeBRLInput(input);
  if (normalized === null) return null;
  const cents = toCents(normalized);
  if (cents === null || cents < 0) return null;
  return cents;
}

/** "2026-12-01" → "12/2026". */
export function formatCompetence(competence: string): string {
  if (!/^\d{4}-\d{2}/.test(competence)) return competence;
  return `${competence.slice(5, 7)}/${competence.slice(0, 4)}`;
}

/** "2026-12-01" → "2026-12" (value accepted by `<input type="month">`). */
export function competenceToMonthInput(competence: string): string {
  if (!/^\d{4}-\d{2}/.test(competence)) return "";
  return competence.slice(0, 7);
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

/** First day of the current month in America/Sao_Paulo (`YYYY-MM-01`). */
export function currentCompetence(now: Date = new Date()): string {
  return `${todayIsoDate(now).slice(0, 7)}-01`;
}
