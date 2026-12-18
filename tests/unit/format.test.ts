import { describe, expect, it } from "vitest";
import {
  formatCategoryLabel,
  formatCents,
  formatCentsRange,
  formatIsoDate,
  formatIsoDateShort,
  formatPeriodLabel,
  formatShare,
} from "@/lib/format/currency";

describe("formatCents (pt-BR, from integer cents)", () => {
  it("formats the golden KPI values with dot thousands and comma decimals", () => {
    expect(formatCents(189_256)).toBe("R$ 1.892,56");
    expect(formatCents(1_024_700)).toBe("R$ 10.247,00");
    expect(formatCents(812_949)).toBe("R$ 8.129,49");
    expect(formatCents(211_751)).toBe("R$ 2.117,51");
  });

  it("formats small and zero amounts", () => {
    expect(formatCents(0)).toBe("R$ 0,00");
    expect(formatCents(139)).toBe("R$ 1,39");
    expect(formatCents(11_000)).toBe("R$ 110,00");
  });

  it("rejects non-integer cents instead of rounding", () => {
    expect(() => formatCents(1892.56)).toThrow(RangeError);
    expect(() => formatCents(Number.NaN)).toThrow(RangeError);
  });

  it("formats a range only when the bounds differ", () => {
    expect(formatCentsRange(6000, 6000)).toBe("R$ 60,00");
    expect(formatCentsRange(6000, 10_000)).toBe("R$ 60,00 – R$ 100,00");
  });

  it("formats shares", () => {
    expect(formatShare(0.25)).toBe("25%");
    expect(formatShare(1)).toBe("100%");
    expect(() => formatShare(-1)).toThrow(RangeError);
  });

  it("formats ISO dates without timezone math", () => {
    expect(formatIsoDateShort("2026-11-30")).toBe("30/11");
    expect(formatIsoDateShort("2026-12-18")).toBe("18/12");
    expect(formatIsoDate("2026-12-18")).toBe("18/12/2026");
    expect(formatPeriodLabel("2026-11-30", "2026-12-18")).toBe("30/11–18/12");
  });

  it("humanizes slug-like category names for display", () => {
    expect(formatCategoryLabel("comida")).toBe("Comida");
    expect(formatCategoryLabel("presente_natal_familia")).toBe("Presente natal familia");
    expect(formatCategoryLabel("Lazer e cultura")).toBe("Lazer e cultura");
  });
});
