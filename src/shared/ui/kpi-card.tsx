import type { ReactNode } from "react";

/**
 * The stat card — "a number that matters" (SDD/DESIGN.md §5).
 *
 * Part of the design system, not of one page: any screen that shows a metric
 * uses this card, so the accent and the hover glow are decided once. The label
 * is the mono header, the value is the argument (Manrope extrabold, never
 * mono) and the subtext is the proof, set apart in a quiet footer strip the
 * way the portfolio's KPI cards do it. `visual` is an optional slot for a
 * sparkline or mix bar between the value and the proof.
 */
export function KpiCard({
  label,
  value,
  sub,
  visual,
}: {
  label: string;
  value: string;
  sub: string;
  visual?: ReactNode;
}) {
  return (
    <div className="card-metric">
      <p className="label-mono">{label}</p>
      <p className="mt-4 text-metric-stat-mobile font-extrabold tracking-tight text-primary lg:text-metric-stat">
        {value}
      </p>
      {visual ? <div className="mt-4">{visual}</div> : null}
      <p className="mt-5 rounded border border-border-subtle/60 bg-surface-overlay/50 px-3 py-2 text-body-sm text-text-secondary">
        {sub}
      </p>
    </div>
  );
}
