import { describe, expect, it } from "vitest";
import { parseDetail } from "@/app/salario/_lib/detail";
import {
  centsToInput,
  currentCompetence,
  formatCompetence,
  parseBrlToCents,
  parseNonNegativeBrlToCents,
} from "@/app/salario/_lib/money";
import {
  normalizeCompetence,
  PAYROLL_DEFAULTS,
  parsePayrollForm,
} from "@/app/salario/_lib/schema";
import { computePayroll } from "@/lib/domain/payroll";
import { formatCents } from "@/lib/format/currency";

function formData(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    data.set(key, value);
  }
  return data;
}

function defaultForm(overrides: Record<string, string> = {}): FormData {
  return formData({
    competence: "2026-12",
    gross: PAYROLL_DEFAULTS.gross,
    vale: PAYROLL_DEFAULTS.vale,
    dependents: PAYROLL_DEFAULTS.dependents,
    health: PAYROLL_DEFAULTS.health,
    dental: PAYROLL_DEFAULTS.dental,
    irrfMode: PAYROLL_DEFAULTS.irrfMode,
    ...overrides,
  });
}

describe("money helpers (salário)", () => {
  it("parses pt-BR money inputs into integer cents", () => {
    expect(parseBrlToCents("9.500,00")).toBe(950_000);
    expect(parseBrlToCents("940,00")).toBe(94_000);
    expect(parseBrlToCents("21,21")).toBe(2_121);
    expect(parseBrlToCents("R$ 3.800,00")).toBe(380_000);
    expect(parseBrlToCents("1234.56")).toBe(123_456);
    expect(parseBrlToCents("1234")).toBe(123_400);
    expect(parseBrlToCents("0,00")).toBeNull();
    expect(parseBrlToCents("-10,00")).toBeNull();
    expect(parseBrlToCents("abc")).toBeNull();
  });

  it("accepts zero for discounts but rejects negatives", () => {
    expect(parseNonNegativeBrlToCents("0,00")).toBe(0);
    expect(parseNonNegativeBrlToCents("21,21")).toBe(2_121);
    expect(parseNonNegativeBrlToCents("-1,00")).toBeNull();
    expect(parseNonNegativeBrlToCents("")).toBeNull();
  });

  it("formats competence and month input", () => {
    expect(formatCompetence("2026-12-01")).toBe("12/2026");
    expect(currentCompetence(new Date("2026-12-18T12:00:00-03:00"))).toBe("2026-12-01");
    expect(normalizeCompetence("2026-12")).toBe("2026-12-01");
    expect(normalizeCompetence("2026-12-01")).toBe("2026-12-01");
    expect(normalizeCompetence("2026-13")).toBeNull();
    expect(normalizeCompetence("")).toBeNull();
  });

  it("round-trips cents to editable input", () => {
    expect(centsToInput(2_121)).toBe("21,21");
    expect(centsToInput(950_000)).toBe("9500,00");
  });
});

describe("parsePayrollForm — holerite 31/12", () => {
  it("parses the payslip defaults and yields the golden net R$ 2.422,93", () => {
    const parsed = parsePayrollForm(defaultForm());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data).toEqual({
      competence: "2026-12-01",
      grossCents: 950_000,
      valeCents: 380_000,
      dependents: 2,
      healthCents: 94_000,
      dentalCents: 2_121,
      irrfMode: "dependent",
    });

    const result = computePayroll({
      grossCents: parsed.data.grossCents,
      valeCents: parsed.data.valeCents,
      dependents: parsed.data.dependents,
      healthCents: parsed.data.healthCents,
      dentalCents: parsed.data.dentalCents,
      irrfMode: parsed.data.irrfMode,
    });
    expect(result.netCents).toBe(242_293);
    expect(formatCents(result.netCents)).toBe("R$ 2.422,93");
    expect(result.inssCents).toBe(98_809);
    expect(result.irrfCents).toBe(132_777);
  });

  it("accepts blank optional discounts as zero and rejects invalid input", () => {
    const blank = parsePayrollForm(defaultForm({ vale: "", health: "", dental: "" }));
    expect(blank.success).toBe(true);
    if (blank.success) {
      expect(blank.data.valeCents).toBe(0);
      expect(blank.data.healthCents).toBe(0);
      expect(blank.data.dentalCents).toBe(0);
    }

    const bad = parsePayrollForm(
      defaultForm({ competence: "2026-13", gross: "0,00", dependents: "21" }),
    );
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.fieldErrors.competence).toBeDefined();
      expect(bad.fieldErrors.gross).toBeDefined();
      expect(bad.fieldErrors.dependents).toBeDefined();
    }

    const valeOverGross = parsePayrollForm(
      defaultForm({ gross: "1.000,00", vale: "3.800,00" }),
    );
    expect(valeOverGross.success).toBe(false);
    if (!valeOverGross.success) {
      expect(valeOverGross.fieldErrors.vale).toBeDefined();
    }
  });

  it("defaults an empty irrfMode to dependent", () => {
    const parsed = parsePayrollForm(defaultForm({ irrfMode: "" }));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.irrfMode).toBe("dependent");
  });
});

describe("parseDetail — stored jsonb breakdown", () => {
  const detail = computePayroll({
    grossCents: 950_000,
    valeCents: 380_000,
    dependents: 2,
    healthCents: 94_000,
    dentalCents: 2_121,
  });

  it("reads a stored PayrollResult breakdown", () => {
    const parsed = parseDetail(detail);
    expect(parsed).not.toBeNull();
    expect(parsed?.irrfMode).toBe("dependent");
    expect(parsed?.irrfBaseCents).toBe(813_273);
    expect(parsed?.irrfRateBps).toBe(2_750);
    expect(parsed?.totalDeductionsCents).toBe(707_707);
  });

  it("degrades malformed detail to null", () => {
    expect(parseDetail(null)).toBeNull();
    expect(parseDetail({})).toBeNull();
    expect(parseDetail({ irrfMode: "other" })).toBeNull();
  });
});
