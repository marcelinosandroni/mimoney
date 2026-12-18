/**
 * Payroll domain — pure calculation of a monthly net salary.
 *
 * All money is integer cents and all rates are basis points (1 bps = 0.01%),
 * so the computation stays exact until the final rounding. Nothing here
 * touches the database, the clock or the environment.
 *
 * 2026 tables (validated against the 31/12 payslip fixture in
 * tests/fixtures/financeiro/contas.csv, calculation dated 18/12/2026):
 *
 * - INSS progressive: 7.5% up to R$ 1.621,00; 9% up to R$ 2.902,84;
 *   12% up to R$ 4.354,27; 14% up to the ceiling of R$ 8.475,55, which caps
 *   the contribution at R$ 988,09.
 * - IRRF: exempt up to R$ 2.428,80; 7.5% (deduct R$ 182,16); 15% (deduct
 *   R$ 394,16); 22.5% (deduct R$ 675,49); 27.5% (deduct R$ 908,73).
 *   Each dependent deducts R$ 189,59 from the IRRF base.
 * - Simplified IRRF base deduction: R$ 607,20, used in place of the dependent
 *   deductions (INSS is still deducted), per the fixture's calculation note.
 *
 * Health and dental are fixed post-tax discounts: they reduce the net amount
 * but never the INSS or IRRF bases.
 */

const BPS_DENOMINATOR = 10_000;
const MAX_DEPENDENTS = 20;

export interface InssBracket {
  /** Upper bound of the bracket, inclusive, in cents. */
  readonly upToCents: number;
  /** Marginal rate in basis points (750 = 7.5%). */
  readonly rateBps: number;
}

export interface InssTable {
  readonly year: number;
  /** Contribution ceiling (teto) in cents; salary above this is not taxed. */
  readonly ceilingCents: number;
  readonly brackets: readonly InssBracket[];
}

export interface IrrfBracket {
  /** Upper bound of the bracket, inclusive, in cents; `null` = no upper bound. */
  readonly upToCents: number | null;
  readonly rateBps: number;
  /** Parcela a deduzir in cents. */
  readonly deductionCents: number;
}

export interface IrrfTable {
  readonly year: number;
  readonly brackets: readonly IrrfBracket[];
  /** Deduction from the IRRF base per legal dependent, in cents. */
  readonly dependentDeductionCents: number;
  /** Simplified deduction from the IRRF base, in cents. */
  readonly simplifiedDeductionCents: number;
}

/** INSS progressive table effective in 2026. */
export const INSS_TABLE_2026: InssTable = {
  year: 2026,
  ceilingCents: 847_555,
  brackets: [
    { upToCents: 162_100, rateBps: 750 },
    { upToCents: 290_284, rateBps: 900 },
    { upToCents: 435_427, rateBps: 1_200 },
    { upToCents: 847_555, rateBps: 1_400 },
  ],
};

/** IRRF monthly table effective in 2026. */
export const IRRF_TABLE_2026: IrrfTable = {
  year: 2026,
  dependentDeductionCents: 18_959,
  simplifiedDeductionCents: 60_720,
  brackets: [
    { upToCents: 242_880, rateBps: 0, deductionCents: 0 },
    { upToCents: 282_665, rateBps: 750, deductionCents: 18_216 },
    { upToCents: 375_105, rateBps: 1_500, deductionCents: 39_416 },
    { upToCents: 466_468, rateBps: 2_250, deductionCents: 67_549 },
    { upToCents: null, rateBps: 2_750, deductionCents: 90_873 },
  ],
};

/** Max INSS contribution in 2026 (14% on the R$ 8.475,55 ceiling). */
export const INSS_MAX_CONTRIBUTION_CENTS_2026 = 98_809;
/** IRRF rate at the top bracket (27.5%) in basis points. */
export const IRRF_TOP_RATE_BPS_2026 = 2_750;
/** Parcela a deduzir for the 27.5% IRRF bracket, in cents. */
export const IRRF_TOP_DEDUCTION_CENTS_2026 = 90_873;
/** IRRF deduction per dependent, in cents. */
export const IRRF_DEPENDENT_DEDUCTION_CENTS_2026 = 18_959;
/** Simplified IRRF base deduction, in cents. */
export const IRRF_SIMPLIFIED_DEDUCTION_CENTS_2026 = 60_720;

/**
 * How the IRRF base deduction is chosen:
 * - `dependent`: dependents × R$ 189,59 (default; reproduces the 31/12 payslip);
 * - `simplified`: the fixed R$ 607,20 deduction instead of dependents;
 * - `auto`: whichever mode yields the lower IRRF (employers usually withhold
 *   the smaller tax).
 */
export type IrrfMode = "dependent" | "simplified" | "auto";
export type AppliedIrrfMode = Exclude<IrrfMode, "auto">;

export interface PayrollInput {
  readonly grossCents: number;
  readonly valeCents?: number;
  readonly dependents?: number;
  readonly healthCents?: number;
  readonly dentalCents?: number;
  readonly otherDeductionsCents?: number;
  readonly inssTable2026?: InssTable;
  readonly irrfTable2026?: IrrfTable;
  readonly irrfMode?: IrrfMode;
}

export interface InssBracketContribution {
  readonly upToCents: number;
  readonly rateBps: number;
  readonly taxableCents: number;
  readonly contributionCents: number;
}

export interface PayrollResult {
  readonly grossCents: number;
  readonly valeCents: number;
  readonly dependents: number;
  readonly healthCents: number;
  readonly dentalCents: number;
  readonly otherDeductionsCents: number;
  /** Gross capped at the INSS ceiling. */
  readonly inssBaseCents: number;
  readonly inssCents: number;
  readonly inssBrackets: readonly InssBracketContribution[];
  readonly irrfMode: AppliedIrrfMode;
  /** Deduction subtracted from gross to reach the IRRF base. */
  readonly irrfBaseDeductionCents: number;
  readonly irrfBaseCents: number;
  readonly irrfRateBps: number;
  /** Parcela a deduzir of the bracket applied to the IRRF base. */
  readonly irrfBracketDeductionCents: number;
  readonly irrfCents: number;
  readonly totalDeductionsCents: number;
  readonly netCents: number;
}

interface InssComputation {
  readonly baseCents: number;
  readonly contributionCents: number;
  readonly brackets: readonly InssBracketContribution[];
}

interface IrrfComputation {
  readonly baseCents: number;
  readonly rateBps: number;
  readonly bracketDeductionCents: number;
  readonly taxCents: number;
}

function assertCents(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer number of cents`);
  }
}

function assertDependents(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_DEPENDENTS) {
    throw new RangeError(`dependents must be an integer between 0 and ${MAX_DEPENDENTS}`);
  }
}

function assertInssTable(table: InssTable): void {
  if (!Number.isSafeInteger(table.ceilingCents) || table.ceilingCents <= 0) {
    throw new RangeError("inssTable2026.ceilingCents must be a positive integer");
  }
  if (table.brackets.length === 0) {
    throw new RangeError("inssTable2026.brackets must not be empty");
  }
  let previousUpTo = 0;
  for (const bracket of table.brackets) {
    if (!Number.isSafeInteger(bracket.upToCents) || bracket.upToCents <= previousUpTo) {
      throw new RangeError("inssTable2026 brackets must have ascending positive bounds");
    }
    if (!Number.isSafeInteger(bracket.rateBps) || bracket.rateBps < 0) {
      throw new RangeError(
        "inssTable2026 bracket rates must be non-negative integer bps",
      );
    }
    previousUpTo = bracket.upToCents;
  }
}

function assertIrrfTable(table: IrrfTable): void {
  if (table.brackets.length === 0) {
    throw new RangeError("irrfTable2026.brackets must not be empty");
  }
  assertCents("irrfTable2026.dependentDeductionCents", table.dependentDeductionCents);
  assertCents("irrfTable2026.simplifiedDeductionCents", table.simplifiedDeductionCents);
  let previousUpTo = 0;
  table.brackets.forEach((bracket, index) => {
    const isLast = index === table.brackets.length - 1;
    if (bracket.upToCents === null) {
      if (!isLast) {
        throw new RangeError("irrfTable2026: only the last bracket may be open-ended");
      }
    } else {
      if (!Number.isSafeInteger(bracket.upToCents) || bracket.upToCents <= previousUpTo) {
        throw new RangeError(
          "irrfTable2026 brackets must have ascending positive bounds",
        );
      }
      previousUpTo = bracket.upToCents;
    }
    if (!Number.isSafeInteger(bracket.rateBps) || bracket.rateBps < 0) {
      throw new RangeError(
        "irrfTable2026 bracket rates must be non-negative integer bps",
      );
    }
    assertCents("irrfTable2026 bracket deductionCents", bracket.deductionCents);
  });
}

function computeInss(grossCents: number, table: InssTable): InssComputation {
  const baseCents = Math.min(grossCents, table.ceilingCents);
  let previousUpTo = 0;
  let contributionNumerator = 0;
  const brackets: InssBracketContribution[] = [];

  for (const bracket of table.brackets) {
    if (baseCents <= previousUpTo) break;
    const upperCents = Math.min(baseCents, bracket.upToCents);
    const taxableCents = upperCents - previousUpTo;
    const numerator = taxableCents * bracket.rateBps;
    contributionNumerator += numerator;
    brackets.push({
      upToCents: bracket.upToCents,
      rateBps: bracket.rateBps,
      taxableCents,
      contributionCents: Math.round(numerator / BPS_DENOMINATOR),
    });
    previousUpTo = bracket.upToCents;
  }

  const contributionCents = Math.round(contributionNumerator / BPS_DENOMINATOR);

  // Each bracket is shown rounded to the cent; push the rounding residual into
  // the last taxed bracket so the breakdown sums exactly to the total.
  const roundedSum = brackets.reduce((sum, row) => sum + row.contributionCents, 0);
  const residual = contributionCents - roundedSum;
  const lastIndex = brackets.length - 1;
  const last = brackets[lastIndex];
  if (residual !== 0 && last) {
    brackets[lastIndex] = {
      ...last,
      contributionCents: last.contributionCents + residual,
    };
  }

  return { baseCents, contributionCents, brackets };
}

function findIrrfBracket(baseCents: number, table: IrrfTable): IrrfBracket {
  for (const bracket of table.brackets) {
    if (bracket.upToCents === null || baseCents <= bracket.upToCents) return bracket;
  }
  const last = table.brackets[table.brackets.length - 1];
  if (!last) throw new RangeError("irrfTable2026.brackets must not be empty");
  return last;
}

function computeIrrf(
  grossCents: number,
  inssCents: number,
  baseDeductionCents: number,
  table: IrrfTable,
): IrrfComputation {
  const baseCents = Math.max(0, grossCents - inssCents - baseDeductionCents);
  const bracket = findIrrfBracket(baseCents, table);
  const grossTaxCents = Math.round((baseCents * bracket.rateBps) / BPS_DENOMINATOR);
  const taxCents = Math.max(0, grossTaxCents - bracket.deductionCents);
  return {
    baseCents,
    rateBps: bracket.rateBps,
    bracketDeductionCents: bracket.deductionCents,
    taxCents,
  };
}

export function computePayroll(input: PayrollInput): PayrollResult {
  const {
    grossCents,
    valeCents = 0,
    dependents = 0,
    healthCents = 0,
    dentalCents = 0,
    otherDeductionsCents = 0,
    inssTable2026 = INSS_TABLE_2026,
    irrfTable2026 = IRRF_TABLE_2026,
    irrfMode = "dependent",
  } = input;

  assertCents("grossCents", grossCents);
  assertCents("valeCents", valeCents);
  assertCents("healthCents", healthCents);
  assertCents("dentalCents", dentalCents);
  assertCents("otherDeductionsCents", otherDeductionsCents);
  assertDependents(dependents);
  assertInssTable(inssTable2026);
  assertIrrfTable(irrfTable2026);

  const inss = computeInss(grossCents, inssTable2026);

  const dependentDeductionCents = dependents * irrfTable2026.dependentDeductionCents;
  const dependentIrrf = computeIrrf(
    grossCents,
    inss.contributionCents,
    dependentDeductionCents,
    irrfTable2026,
  );
  const simplifiedDeductionCents = irrfTable2026.simplifiedDeductionCents;
  const simplifiedIrrf = computeIrrf(
    grossCents,
    inss.contributionCents,
    simplifiedDeductionCents,
    irrfTable2026,
  );

  let appliedMode: AppliedIrrfMode;
  let irrf: IrrfComputation;
  let irrfBaseDeductionCents: number;

  if (irrfMode === "dependent") {
    appliedMode = "dependent";
    irrf = dependentIrrf;
    irrfBaseDeductionCents = dependentDeductionCents;
  } else if (irrfMode === "simplified") {
    appliedMode = "simplified";
    irrf = simplifiedIrrf;
    irrfBaseDeductionCents = simplifiedDeductionCents;
  } else {
    const useSimplified = simplifiedIrrf.taxCents < dependentIrrf.taxCents;
    appliedMode = useSimplified ? "simplified" : "dependent";
    irrf = useSimplified ? simplifiedIrrf : dependentIrrf;
    irrfBaseDeductionCents = useSimplified
      ? simplifiedDeductionCents
      : dependentDeductionCents;
  }

  const totalDeductionsCents =
    valeCents +
    inss.contributionCents +
    irrf.taxCents +
    healthCents +
    dentalCents +
    otherDeductionsCents;
  const netCents = grossCents - totalDeductionsCents;

  return {
    grossCents,
    valeCents,
    dependents,
    healthCents,
    dentalCents,
    otherDeductionsCents,
    inssBaseCents: inss.baseCents,
    inssCents: inss.contributionCents,
    inssBrackets: inss.brackets,
    irrfMode: appliedMode,
    irrfBaseDeductionCents,
    irrfBaseCents: irrf.baseCents,
    irrfRateBps: irrf.rateBps,
    irrfBracketDeductionCents: irrf.bracketDeductionCents,
    irrfCents: irrf.taxCents,
    totalDeductionsCents,
    netCents,
  };
}
