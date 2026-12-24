import { describe, expect, it } from "vitest";
import {
  buildDonutSegments,
  buildSparkline,
  clampRatio,
  cumulativeSeries,
} from "@/shared/lib/chart-geometry";

describe("sparkline geometry", () => {
  it("returns empty paths for an empty series (never draws a fake line)", () => {
    const geometry = buildSparkline([]);
    expect(geometry).toEqual({
      linePath: "",
      areaPath: "",
      min: 0,
      max: 0,
      first: 0,
      last: 0,
    });
  });

  it("draws a line inside the box with first/last reflecting the data", () => {
    const geometry = buildSparkline([1, 3, 2], { width: 100, height: 32, padding: 2 });
    expect(geometry.linePath.startsWith("M2 ")).toBe(true);
    expect(geometry.linePath).toContain("L50");
    expect(geometry.linePath).toContain("L98");
    expect(geometry.first).toBe(1);
    expect(geometry.last).toBe(2);
    expect(geometry.min).toBe(1);
    expect(geometry.max).toBe(3);
    // Every y stays inside the padded box (2..30).
    const ys = [...geometry.linePath.matchAll(/[ML]\d+(?:\.\d+)? (\d+(?:\.\d+)?)/g)].map(
      (m) => Number(m[1]),
    );
    expect(ys.length).toBe(3);
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(2);
      expect(y).toBeLessThanOrEqual(30);
    }
    // Area closes on the baseline (height - padding = 30) back to the start x.
    expect(geometry.areaPath).toContain("L98 30");
    expect(geometry.areaPath).toMatch(/L2 30 Z$/);
  });

  it("draws a flat mid-height line when every value is equal or there is one value", () => {
    const flat = buildSparkline([5, 5, 5], { width: 100, height: 32, padding: 2 });
    expect(flat.linePath).toBe("M2 16 L50 16 L98 16");
    const single = buildSparkline([7], { width: 100, height: 32, padding: 2 });
    expect(single.linePath).toBe("M2 16 L98 16");
    expect(single.first).toBe(7);
    expect(single.last).toBe(7);
  });

  it("handles negative values (cumulative series below zero)", () => {
    const geometry = buildSparkline([-5, 0, 5], { width: 100, height: 32, padding: 2 });
    expect(geometry.min).toBe(-5);
    expect(geometry.max).toBe(5);
    // Highest value sits at the top padding, lowest at the bottom padding.
    expect(geometry.linePath).toBe("M2 30 L50 16 L98 2");
  });
});

describe("cumulativeSeries", () => {
  it("returns the running total", () => {
    expect(cumulativeSeries([1, -2, 3])).toEqual([1, -1, 2]);
    expect(cumulativeSeries([])).toEqual([]);
    expect(cumulativeSeries([0, 0])).toEqual([0, 0]);
  });
});

describe("donut segments", () => {
  it("normalizes shares and accumulates offsets", () => {
    const segments = buildDonutSegments([0.5, 0.25, 0.25]);
    expect(segments).toEqual([
      { fraction: 0.5, offset: 0 },
      { fraction: 0.25, offset: 0.5 },
      { fraction: 0.25, offset: 0.75 },
    ]);
  });

  it("ignores zero/negative weights without producing NaN", () => {
    const segments = buildDonutSegments([0, 0]);
    expect(segments).toEqual([
      { fraction: 0, offset: 0 },
      { fraction: 0, offset: 0 },
    ]);
    const mixed = buildDonutSegments([0, 2, -3, 2]);
    expect(mixed.map((segment) => segment.fraction)).toEqual([0, 0.5, 0, 0.5]);
    expect(mixed.map((segment) => segment.offset)).toEqual([0, 0, 0.5, 0.5]);
  });

  it("re-normalizes weights that do not sum to 1", () => {
    const segments = buildDonutSegments([3, 1]);
    expect(segments[0]?.fraction).toBeCloseTo(0.75, 10);
    expect(segments[1]?.offset).toBeCloseTo(0.75, 10);
  });
});

describe("clampRatio", () => {
  it("clamps to 0..1 and collapses non-finite input to 0", () => {
    expect(clampRatio(-2)).toBe(0);
    expect(clampRatio(0.4)).toBe(0.4);
    expect(clampRatio(3)).toBe(1);
    expect(clampRatio(Number.NaN)).toBe(0);
    expect(clampRatio(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
