import { describe, expect, it } from "vitest";

import {
  computePayroll,
  INSS_MAX_CONTRIBUTION_CENTS_2026,
  INSS_TABLE_2026,
  IRRF_DEPENDENT_DEDUCTION_CENTS_2026,
  IRRF_SIMPLIFIED_DEDUCTION_CENTS_2026,
  IRRF_TABLE_2026,
  IRRF_TOP_DEDUCTION_CENTS_2026,
  IRRF_TOP_RATE_BPS_2026,
} from "@/lib/domain/payroll";

const PAYSLIP_31_12 = {
  grossCents: 950_000,
  valeCents: 380_000,
  dependents: 2,
  healthCents: 94_000,
  dentalCents: 2_121,
} as const;

describe("computePayroll — holerite 31/12 (fixture contas.csv)", () => {
  it("matches the golden net of R$ 2.422,93 with full breakdown", () => {
    const result = computePayroll(PAYSLIP_31_12);

    expect(result.inssBaseCents).toBe(847_555);
    expect(result.inssCents).toBe(98_809);
    expect(result.irrfBaseDeductionCents).toBe(37_918);
    expect(result.irrfBaseCents).toBe(813_273);
    expect(result.irrfRateBps).toBe(2_750);
    expect(result.irrfBracketDeductionCents).toBe(90_873);
    expect(result.irrfCents).toBe(132_777);
    expect(result.totalDeductionsCents).toBe(707_707);
    expect(result.netCents).toBe(242_293);
    expect(result.irrfMode).toBe("dependent");
  });

  it("shows the progressive INSS brackets that add up to R$ 988,09", () => {
    const result = computePayroll(PAYSLIP_31_12);

    expect(result.inssBrackets).toEqual([
      {
        upToCents: 162_100,
        rateBps: 750,
        taxableCents: 162_100,
        contributionCents: 12_158,
      },
      {
        upToCents: 290_284,
        rateBps: 900,
        taxableCents: 128_184,
        contributionCents: 11_537,
      },
      {
        upToCents: 435_427,
        rateBps: 1_200,
        taxableCents: 145_143,
        contributionCents: 17_417,
      },
      {
        upToCents: 847_555,
        rateBps: 1_400,
        taxableCents: 412_128,
        contributionCents: 57_697,
      },
    ]);
    const bracketSum = result.inssBrackets.reduce(
      (sum, bracket) => sum + bracket.contributionCents,
      0,
    );
    expect(bracketSum).toBe(result.inssCents);
  });

  it("without dental: net R$ 2.444,14", () => {
    const result = computePayroll({ ...PAYSLIP_31_12, dentalCents: 0 });

    expect(result.dentalCents).toBe(0);
    expect(result.inssCents).toBe(98_809);
    expect(result.irrfCents).toBe(132_777);
    expect(result.netCents).toBe(244_414);
  });

  it("with the simplified IRRF deduction: IRRF R$ 1.265,07, net R$ 2.485,63", () => {
    const result = computePayroll({ ...PAYSLIP_31_12, irrfMode: "simplified" });

    expect(result.irrfMode).toBe("simplified");
    expect(result.irrfBaseDeductionCents).toBe(60_720);
    expect(result.irrfBaseCents).toBe(790_471);
    expect(result.irrfCents).toBe(126_507);
    expect(result.netCents).toBe(248_563);
  });

  it("auto mode applies the lower IRRF (simplified) for this payslip", () => {
    const result = computePayroll({ ...PAYSLIP_31_12, irrfMode: "auto" });

    expect(result.irrfMode).toBe("simplified");
    expect(result.irrfCents).toBe(126_507);
    expect(result.netCents).toBe(248_563);
  });

  it("auto mode keeps the dependent deduction when dependents give the lower IRRF", () => {
    // 6 dependents × R$ 189,59 = R$ 1.137,54 > R$ 607,20 simplified deduction.
    const result = computePayroll({
      ...PAYSLIP_31_12,
      dependents: 6,
      irrfMode: "auto",
    });

    expect(result.irrfMode).toBe("dependent");
    expect(result.irrfBaseDeductionCents).toBe(113_754);
  });

  it("accepts explicit 2026 tables and matches the default result", () => {
    const result = computePayroll({
      ...PAYSLIP_31_12,
      inssTable2026: INSS_TABLE_2026,
      irrfTable2026: IRRF_TABLE_2026,
    });

    expect(result.netCents).toBe(242_293);
  });
});

describe("computePayroll — 2026 tables", () => {
  it("pins the named 2026 constants to the fixture values", () => {
    expect(INSS_MAX_CONTRIBUTION_CENTS_2026).toBe(98_809);
    expect(IRRF_TOP_RATE_BPS_2026).toBe(2_750);
    expect(IRRF_TOP_DEDUCTION_CENTS_2026).toBe(90_873);
    expect(IRRF_DEPENDENT_DEDUCTION_CENTS_2026).toBe(18_959);
    expect(IRRF_SIMPLIFIED_DEDUCTION_CENTS_2026).toBe(60_720);
    expect(INSS_TABLE_2026.year).toBe(2026);
    expect(IRRF_TABLE_2026.year).toBe(2026);
  });

  it("caps INSS at R$ 988,09 for any salary above the R$ 8.475,55 ceiling", () => {
    const atCeiling = computePayroll({ grossCents: 847_555 });
    const aboveCeiling = computePayroll({ grossCents: 2_000_000 });

    expect(atCeiling.inssCents).toBe(98_809);
    expect(aboveCeiling.inssBaseCents).toBe(847_555);
    expect(aboveCeiling.inssCents).toBe(98_809);
  });

  it("computes INSS progressively on lower salaries", () => {
    expect(computePayroll({ grossCents: 162_100 }).inssCents).toBe(12_158);
    expect(computePayroll({ grossCents: 290_284 }).inssCents).toBe(23_694);
    // 2.902,84 → 7.5% + 9%, cutting inside the 12% bracket at 4.000,00.
    const mid = computePayroll({ grossCents: 400_000 });
    expect(mid.inssCents).toBe(36_860);
  });

  it("exempts IRRF when the base falls in the exemption bracket", () => {
    const result = computePayroll({ grossCents: 250_000, dependents: 0 });

    // 2.500,00 − INSS 202,81 = 2.297,19 < R$ 2.428,80 exemption.
    expect(result.irrfBaseCents).toBeLessThanOrEqual(242_880);
    expect(result.irrfCents).toBe(0);
    expect(result.netCents).toBe(250_000 - result.inssCents);
  });

  it("subtracts health and dental as fixed discounts, never touching INSS/IRRF", () => {
    const withHealth = computePayroll({
      grossCents: 500_000,
      healthCents: 94_000,
      dentalCents: 2_121,
    });
    const withoutHealth = computePayroll({ grossCents: 500_000 });

    expect(withHealth.inssCents).toBe(withoutHealth.inssCents);
    expect(withHealth.irrfCents).toBe(withoutHealth.irrfCents);
    expect(withHealth.netCents).toBe(withoutHealth.netCents - 96_121);
  });

  it("keeps otherDeductionsCents optional and included in the total", () => {
    const base = computePayroll({ grossCents: 500_000 });
    const withOther = computePayroll({
      grossCents: 500_000,
      otherDeductionsCents: 1_500,
    });

    expect(withOther.totalDeductionsCents).toBe(base.totalDeductionsCents + 1_500);
    expect(withOther.netCents).toBe(base.netCents - 1_500);
  });
});

describe("computePayroll — validation and pure-table overrides", () => {
  it("rejects invalid money, dependents and tables", () => {
    expect(() => computePayroll({ grossCents: -1 })).toThrow(RangeError);
    expect(() => computePayroll({ grossCents: 100.5 })).toThrow(RangeError);
    expect(() => computePayroll({ grossCents: 1_000, valeCents: -1 })).toThrow(
      RangeError,
    );
    expect(() => computePayroll({ grossCents: 1_000, dependents: 21 })).toThrow(
      RangeError,
    );
    expect(() =>
      computePayroll({
        grossCents: 1_000,
        inssTable2026: { ...INSS_TABLE_2026, brackets: [] },
      }),
    ).toThrow(RangeError);
    expect(() =>
      computePayroll({
        grossCents: 1_000,
        irrfTable2026: {
          ...IRRF_TABLE_2026,
          brackets: [
            { upToCents: null, rateBps: 0, deductionCents: 0 },
            { upToCents: 100, rateBps: 0, deductionCents: 0 },
          ],
        },
      }),
    ).toThrow(RangeError);
  });

  it("uses caller-supplied tables instead of the 2026 constants", () => {
    const result = computePayroll({
      grossCents: 100_000,
      inssTable2026: {
        year: 2099,
        ceilingCents: 100_000,
        brackets: [{ upToCents: 100_000, rateBps: 1_000 }],
      },
      irrfTable2026: {
        year: 2099,
        dependentDeductionCents: 0,
        simplifiedDeductionCents: 0,
        brackets: [{ upToCents: null, rateBps: 500, deductionCents: 0 }],
      },
    });

    expect(result.inssCents).toBe(10_000);
    expect(result.irrfBaseCents).toBe(90_000);
    expect(result.irrfCents).toBe(4_500);
    expect(result.netCents).toBe(85_500);
  });
});
