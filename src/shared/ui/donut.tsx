import { buildDonutSegments } from "@/shared/lib/chart-geometry";
import { cn } from "@/shared/lib/cn";

export interface DonutSlice {
  key: string;
  label: string;
  /** Value in cents or any unit; only used for the accessible description. */
  value: number;
  /** Fraction of the ring (0..1); normalized again by `buildDonutSegments`. */
  share: number;
}

/**
 * Ring palette: only carbon tokens (`--color-primary`, `--color-secondary`,
 * `--color-tertiary`, text tones), dimmed by strokeOpacity so eight slices
 * stay distinguishable without a single new colour.
 */
const PALETTE = [
  { stroke: "var(--color-primary)", opacity: 1 },
  { stroke: "var(--color-secondary)", opacity: 1 },
  { stroke: "var(--color-tertiary)", opacity: 1 },
  { stroke: "var(--color-primary)", opacity: 0.55 },
  { stroke: "var(--color-secondary)", opacity: 0.55 },
  { stroke: "var(--color-tertiary)", opacity: 0.55 },
  { stroke: "var(--color-text-secondary)", opacity: 1 },
  { stroke: "var(--color-text-muted)", opacity: 1 },
] as const;

/**
 * Donut built from SVG strokes on a `pathLength={100}` circle (r = 15.9155 →
 * circumference 100, so dash values are plain percentages). The center label
 * is HTML overlaid on the ring so it stays legible at any size.
 */
export function Donut({
  slices,
  centerValue,
  centerLabel,
  ariaLabel,
  className,
}: {
  slices: readonly DonutSlice[];
  centerValue: string;
  centerLabel: string;
  ariaLabel: string;
  className?: string;
}) {
  const segments = buildDonutSegments(slices.map((slice) => slice.share));

  return (
    <div className={cn("relative aspect-square w-40 shrink-0", className)}>
      <svg
        viewBox="0 0 42 42"
        role="img"
        aria-label={ariaLabel}
        className="h-full w-full -rotate-90"
      >
        <circle
          cx="21"
          cy="21"
          r="15.9155"
          fill="none"
          stroke="var(--color-surface-container-high)"
          strokeWidth="4.5"
        />
        {slices.map((slice, index) => {
          const segment = segments[index];
          if (!segment || segment.fraction <= 0) return null;
          const color = PALETTE[index % PALETTE.length] ?? PALETTE[0];
          return (
            <circle
              key={slice.key}
              cx="21"
              cy="21"
              r="15.9155"
              fill="none"
              stroke={color.stroke}
              strokeOpacity={color.opacity}
              strokeWidth="4.5"
              pathLength={100}
              strokeDasharray={`${segment.fraction * 100} ${Math.max(0, 100 - segment.fraction * 100)}`}
              strokeDashoffset={-segment.offset * 100}
            />
          );
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
        <span className="text-body-md font-extrabold tabular-nums tracking-tight text-text-primary">
          {centerValue}
        </span>
        <span className="label-mono mt-0.5">{centerLabel}</span>
      </div>
    </div>
  );
}
