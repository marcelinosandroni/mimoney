import { buildLancamentosHref, type LancamentosFilters } from "../_lib/schema";

interface LancamentosPaginationProps {
  filters: LancamentosFilters;
  total: number;
  page: number;
  totalPages: number;
  limit: number;
}

export function LancamentosPagination({
  filters,
  total,
  page,
  totalPages,
  limit,
}: LancamentosPaginationProps) {
  if (total === 0) return null;

  const first = (page - 1) * limit + 1;
  const last = Math.min(total, page * limit);
  const base = { ...filters, page };

  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
      <p className="label-mono">
        {first}–{last} de {total}
      </p>
      <nav aria-label="Paginação" className="flex items-center gap-2">
        {page > 1 ? (
          <a
            href={buildLancamentosHref(base, { page: page - 1 })}
            className="btn-secondary tap-target whitespace-nowrap"
            rel="prev"
          >
            Anterior
          </a>
        ) : (
          <span
            aria-disabled="true"
            className="btn-secondary tap-target whitespace-nowrap opacity-40"
          >
            Anterior
          </span>
        )}
        <span className="label-mono whitespace-nowrap">
          página {page} de {totalPages}
        </span>
        {page < totalPages ? (
          <a
            href={buildLancamentosHref(base, { page: page + 1 })}
            className="btn-secondary tap-target whitespace-nowrap"
            rel="next"
          >
            Próxima
          </a>
        ) : (
          <span
            aria-disabled="true"
            className="btn-secondary tap-target whitespace-nowrap opacity-40"
          >
            Próxima
          </span>
        )}
      </nav>
    </div>
  );
}
