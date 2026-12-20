/**
 * Chart geometry — pure math for the tiny SVG charts (no React, no DOM).
 *
 * The charts in `shared/ui` only plot values the domain already decided; this
 * module turns a list of numbers into SVG paths/dashes. It never scales money
 * or invents data: an empty list yields an empty path so callers can skip the
 * element instead of drawing a fake line.
 */

export interface SparklineGeometry {
  /** `M.. L..` polyline path in the 0..width × 0..height box. */
  linePath: string;
  /** Closed path down to the baseline, used for the soft area fill. */
  areaPath: string;
  min: number;
  max: number;
  first: number;
  last: number;
}

export interface SparklineOptions {
  width?: number;
  height?: number;
  /** Inner padding in the same units as width/height. */
  padding?: number;
}

function round(value: number): number {
  // Two decimals keep the path compact and deterministic (no float noise).
  return Math.round(value * 100) / 100;
}

/**
 * Builds the line + area path for a sparkline. A single value draws a flat
 * line at mid-height (it is a real datum, not an error); an empty list returns
 * empty paths.
 */
export function buildSparkline(
  values: readonly number[],
  options: SparklineOptions = {},
): SparklineGeometry {
  const width = options.width ?? 100;
  const height = options.height ?? 32;
  const padding = options.padding ?? 2;
  const empty: SparklineGeometry = {
    linePath: "",
    areaPath: "",
    min: 0,
    max: 0,
    first: 0,
    last: 0,
  };
  if (values.length === 0) return empty;

  const data = values.length === 1 ? [values[0] as number, values[0] as number] : values;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min;
  const innerWidth = Math.max(0, width - padding * 2);
  const innerHeight = Math.max(0, height - padding * 2);

  const points = data.map((value, index) => {
    const x = padding + (index / (data.length - 1)) * innerWidth;
    const y =
      span === 0
        ? padding + innerHeight / 2
        : padding + innerHeight - ((value - min) / span) * innerHeight;
    return [round(x), round(y)] as const;
  });

  const linePath = points
    .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x} ${y}`)
    .join(" ");

  const firstPoint = points[0] as readonly [number, number];
  const lastPoint = points[points.length - 1] as readonly [number, number];
  const baseline = round(height - padding);
  const areaPath = `${linePath} L${round(lastPoint[0])} ${baseline} L${round(firstPoint[0])} ${baseline} Z`;

  return {
    linePath,
    areaPath,
    min,
    max,
    first: values[0] as number,
    last: values[values.length - 1] as number,
  };
}

/** Running total of a series: `[1, -2, 3]` → `[1, -1, 2]`. */
export function cumulativeSeries(values: readonly number[]): number[] {
  let running = 0;
  return values.map((value) => {
    running += value;
    return running;
  });
}

export interface DonutSegmentGeometry {
  /** Fraction of the ring (0..1) this slice occupies. */
  fraction: number;
  /** Fraction of the ring where this slice starts (0..1, clockwise from top). */
  offset: number;
}

/**
 * Turns slice weights into ring fractions and offsets. Zero/negative weights
 * stay in the output (callers skip them) so indexes still line up with the
 * legend; an all-zero ring yields zero fractions instead of NaN.
 */
export function buildDonutSegments(shares: readonly number[]): DonutSegmentGeometry[] {
  const weights = shares.map((value) =>
    Number.isFinite(value) && value > 0 ? value : 0,
  );
  const total = weights.reduce((sum, value) => sum + value, 0);
  let cursor = 0;
  return weights.map((weight) => {
    const fraction = total > 0 ? weight / total : 0;
    const segment = { fraction, offset: cursor };
    cursor += fraction;
    return segment;
  });
}

/** 0..1 clamp for progress bars; non-finite input collapses to 0. */
export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
