import type { McpAuditRow } from "@/lib/mcp/audit-read";
import { SCOPE_LABELS } from "../_lib/schema";

function fmtTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 16);
  return `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)} ${time}`;
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * `/config` — latest MCP tool calls for the signed-in owner (`audit_log`,
 * append-only, RLS-scoped). Metadata only: tool, token snapshot, scope,
 * ok/error and duration — never params/results or token material.
 */
export function AuditPanel({ rows, error }: { rows: McpAuditRow[]; error: boolean }) {
  return (
    <section id="auditoria" className="card scroll-mt-20" aria-labelledby="audit-heading">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="label-mono">auditoria MCP</p>
          <h2 id="audit-heading" className="mt-2 text-headline-sm">
            Últimos usos
          </h2>
        </div>
        <p className="label-mono">{rows.length} chamadas recentes</p>
      </div>
      <p className="mt-3 max-w-2xl text-body-md text-text-secondary">
        Cada chamada às tools do MCP (leitura ou escrita) grava uma linha no{" "}
        <span className="font-mono">audit_log</span>. O log é só de acréscimo e visível
        apenas para a sua conta — parâmetros e resultados ficam resumidos, sem segredos.
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-5 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          Não foi possível carregar os últimos usos. Recarregue a página.
        </p>
      ) : null}

      {!error && rows.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed border-border-prominent px-6 py-10 text-center text-body-sm text-text-secondary">
          Nenhuma chamada MCP registrada ainda. Use um token no endpoint{" "}
          <span className="font-mono">/api/mcp</span> e ela aparece aqui.
        </p>
      ) : null}

      {!error && rows.length > 0 ? (
        <div className="mt-6 overflow-x-auto">
          <table className="data-table min-w-[680px]">
            <thead>
              <tr>
                <th scope="col" className="pr-3">
                  Quando (UTC)
                </th>
                <th scope="col" className="pr-3">
                  Ferramenta
                </th>
                <th scope="col" className="pr-3">
                  Token
                </th>
                <th scope="col" className="pr-3">
                  Escopo
                </th>
                <th scope="col" className="pr-3">
                  Resultado
                </th>
                <th scope="col">Duração</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap pr-3 font-mono text-body-sm text-text-secondary">
                    {fmtTimestamp(row.ts)}
                  </td>
                  <td className="pr-3 font-mono text-body-sm text-text-primary">
                    {row.tool}
                  </td>
                  <td className="pr-3 text-body-sm text-text-secondary">
                    {row.tokenName ?? <span className="font-mono">—</span>}
                  </td>
                  <td className="pr-3">
                    {row.scope ? (
                      <span className="chip">{SCOPE_LABELS[row.scope]}</span>
                    ) : (
                      <span className="font-mono text-body-sm text-text-secondary">
                        —
                      </span>
                    )}
                  </td>
                  <td className="pr-3">
                    {row.ok ? (
                      <span className="chip chip-active">ok</span>
                    ) : (
                      <span className="chip text-error" title={row.error ?? undefined}>
                        erro
                      </span>
                    )}
                    {!row.ok && row.error ? (
                      <span className="mt-1 block max-w-[240px] truncate font-mono text-body-sm text-text-secondary">
                        {row.error}
                      </span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap font-mono text-body-sm text-text-secondary">
                    {fmtDuration(row.durationMs)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
