import { buildSparkline } from "@/shared/lib/chart-geometry";
import { cn } from "@/shared/lib/cn";

const TONE_CLASS = {
  primary: "text-primary",
  secondary: "text-secondary",
  tertiary: "text-tertiary",
  error: "text-error",
  muted: "text-text-muted",
} as const;

export type SparklineTone = keyof typeof TONE_CLASS;

/**
 * Tiny trend line for a series the domain already computed. The stroke uses
 * `currentColor` (no hard-coded hex), so the same component inherits the
 * carbon palette via a token class; the area fill is a quiet 12% tint.
 * Exposed as `role="img"` with the caller's summary as accessible name.
 */
export function Sparkline({
  values,
  label,
  tone = "primary",
  height = 32,
  className,
}: {
  values: readonly number[];
  label: string;
  tone?: SparklineTone;
  height?: number;
  className?: string;
}) {
  const geometry = buildSparkline(values, { width: 100, height: 32, padding: 3 });
  if (geometry.linePath === "") return null;

  return (
    <svg
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      className={cn("block w-full overflow-visible", TONE_CLASS[tone], className)}
      style={{ height }}
    >
      <path d={geometry.areaPath} fill="currentColor" fillOpacity={0.12} />
      <path
        d={geometry.linePath}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
