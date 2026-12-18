/**
 * The stat card — "a number that matters" (SDD/DESIGN.md §5).
 *
 * Part of the design system, not of one page: any screen that shows a metric
 * uses this card, so the accent and the hover glow are decided once. The label
 * is the mono header, the value is the argument (Manrope extrabold, never
 * mono) and the subtext is the proof, set apart in a quiet footer strip the
 * way the portfolio's KPI cards do it.
 */
export function KpiCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="card-metric">
      <p className="label-mono">{label}</p>
      <p className="mt-4 text-metric-stat-mobile font-extrabold tracking-tight text-primary lg:text-metric-stat">
        {value}
      </p>
      <p className="mt-5 rounded border border-border-subtle/60 bg-surface-overlay/50 px-3 py-2 text-body-sm text-text-secondary">
        {sub}
      </p>
    </div>
  );
}
