import type { AppliedIrrfMode } from "@/lib/domain/payroll";

export interface PayrollRunDetail {
  irrfMode: AppliedIrrfMode;
  inssBaseCents: number;
  irrfBaseCents: number;
  irrfRateBps: number;
  irrfBracketDeductionCents: number;
  totalDeductionsCents: number;
}

function readNumber(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/** Defensive read of the stored jsonb breakdown — malformed detail degrades to null. */
export function parseDetail(raw: unknown): PayrollRunDetail | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const irrfMode = record.irrfMode;
  if (irrfMode !== "dependent" && irrfMode !== "simplified") return null;
  const inssBaseCents = readNumber(record, "inssBaseCents");
  const irrfBaseCents = readNumber(record, "irrfBaseCents");
  const irrfRateBps = readNumber(record, "irrfRateBps");
  const irrfBracketDeductionCents = readNumber(record, "irrfBracketDeductionCents");
  const totalDeductionsCents = readNumber(record, "totalDeductionsCents");
  if (
    inssBaseCents === null ||
    irrfBaseCents === null ||
    irrfRateBps === null ||
    irrfBracketDeductionCents === null ||
    totalDeductionsCents === null
  ) {
    return null;
  }
  return {
    irrfMode,
    inssBaseCents,
    irrfBaseCents,
    irrfRateBps,
    irrfBracketDeductionCents,
    totalDeductionsCents,
  };
}
