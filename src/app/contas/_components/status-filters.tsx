import { BILL_STATUS_ORDER, type ContasView, STATUS_META } from "../_lib/view";

/**
 * Status filter as plain links: state lives in `?status=<enum>`, so a filtered
 * view is shareable, bookmarked and survives refresh with zero client JS.
 */
export function ContasStatusFilters({ view }: { view: ContasView }) {
  const active = view.filter.status;
  return (
    <nav aria-label="Filtrar contas por status" className="mt-4 flex flex-wrap gap-2">
      <a
        href="/contas"
        aria-current={active === undefined ? "page" : undefined}
        className={`chip tap-target gap-1.5 ${active === undefined ? "chip-active" : ""}`}
      >
        Todos
        <span className="font-mono">{view.total}</span>
      </a>
      {BILL_STATUS_ORDER.map((status) => {
        const isActive = active === status;
        const count = view.statusCounts[status];
        return (
          <a
            key={status}
            href={`/contas?status=${status}`}
            aria-current={isActive ? "page" : undefined}
            className={`chip tap-target gap-1.5 ${isActive ? "chip-active" : ""} ${
              count === 0 ? "opacity-60" : ""
            }`}
          >
            {STATUS_META[status].label}
            <span className="font-mono">{count}</span>
          </a>
        );
      })}
    </nav>
  );
}
