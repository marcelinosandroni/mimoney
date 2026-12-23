"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import type { McpTokenRow } from "@/lib/mcp/token-service";
import {
  INITIAL_TOKEN_ACTION_STATE,
  SCOPE_LABELS,
  TOKEN_SCOPE_OPTIONS,
  type TokenActionState,
} from "../_lib/schema";
import { createTokenAction, revokeTokenFormAction } from "../actions";

function fmtTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 16);
  return `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)} ${time}`;
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-body-sm text-error">
      {message}
    </p>
  );
}

function CreateSubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="btn-primary tap-target"
      disabled={pending}
      aria-busy={pending}
    >
      {pending ? "Criando…" : "Criar token"}
    </button>
  );
}

function tokenStatus(row: McpTokenRow): "active" | "revoked" {
  return row.revokedAt ? "revoked" : "active";
}

function CopyTokenButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="btn-secondary tap-target mt-3 px-3 text-body-sm"
    >
      {copied ? "Copiado!" : "Copiar token"}
    </button>
  );
}

/** Two-step revoke: the first click asks for confirmation, never auto-submits. */
function RevokeTokenForm({ id, name }: { id: string; name: string }) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="btn-secondary tap-target px-3 text-body-sm"
      >
        Revogar
      </button>
    );
  }

  return (
    <form action={revokeTokenFormAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <button
        type="submit"
        className="btn-primary tap-target px-3 text-body-sm"
        aria-label={`Confirmar revogação do token ${name}`}
      >
        Confirmar revogação
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="btn-secondary tap-target px-3 text-body-sm"
      >
        Cancelar
      </button>
    </form>
  );
}

/**
 * `/config` — MCP tokens. The create form keeps the clear token in the action
 * state and renders it ONCE right after creation; the list only ever receives
 * metadata (no hash, no clear text).
 */
export function TokensPanel({
  tokens,
  error,
}: {
  tokens: McpTokenRow[];
  error: boolean;
}) {
  const [state, formAction] = useActionState<TokenActionState, FormData>(
    createTokenAction,
    INITIAL_TOKEN_ACTION_STATE,
  );

  const fieldError = (field: string) => state.fieldErrors?.[field];

  return (
    <section id="tokens" className="card scroll-mt-20" aria-labelledby="tokens-heading">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="label-mono">acesso MCP</p>
          <h2 id="tokens-heading" className="mt-2 text-headline-sm">
            Tokens MCP
          </h2>
        </div>
        <p className="label-mono">
          {tokens.filter((token) => tokenStatus(token) === "active").length} ativos ·{" "}
          {tokens.length} no total
        </p>
      </div>
      <p className="mt-3 max-w-2xl text-body-md text-text-secondary">
        Cada token é um Bearer do endpoint MCP. O banco guarda apenas o hash sha256 — o
        valor em claro aparece uma única vez, na criação. Revogar invalida na hora: a
        próxima chamada com o token recebe 401.
      </p>

      <form
        action={formAction}
        className="mt-6 grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px_auto] sm:items-end"
      >
        <div>
          <label htmlFor="token-name" className="field-label">
            Nome do token
          </label>
          <input
            id="token-name"
            name="name"
            type="text"
            required
            maxLength={60}
            autoComplete="off"
            placeholder="ex.: Hermes dev"
            className="field"
            aria-invalid={fieldError("name") ? true : undefined}
            aria-describedby={fieldError("name") ? "token-name-error" : undefined}
          />
          <FieldError id="token-name-error" message={fieldError("name")} />
        </div>

        <div>
          <label htmlFor="token-scope" className="field-label">
            Escopo
          </label>
          <select
            id="token-scope"
            name="scope"
            defaultValue="read"
            className="field"
            aria-invalid={fieldError("scope") ? true : undefined}
            aria-describedby={fieldError("scope") ? "token-scope-error" : undefined}
          >
            {TOKEN_SCOPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <FieldError id="token-scope-error" message={fieldError("scope")} />
        </div>

        <div>
          <CreateSubmitButton />
        </div>
      </form>
      <p className="mt-2 text-body-sm text-text-secondary">
        O escopo <span className="font-mono">admin</span> fica reservado à rotação via CLI
        (<span className="font-mono">pnpm mcp:token</span>).
      </p>

      {!state.ok && state.message ? (
        <p
          role="alert"
          className="mt-5 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          {state.message}
        </p>
      ) : null}

      {state.created ? (
        <div
          role="status"
          className="mt-5 rounded-xl border border-primary/40 bg-primary/10 p-4"
        >
          <p className="label-mono text-primary">
            token “{state.created.name}” criado · {SCOPE_LABELS[state.created.scope]}
          </p>
          <p className="mt-2 text-body-sm text-text-secondary">
            Copie agora: esta é a única vez que o token em claro é exibido. Depois desta
            página ele não pode ser recuperado — só revogado e recriado.
          </p>
          <code
            data-testid="created-token"
            className="mt-3 block break-all rounded-lg border border-border-prominent bg-surface-base px-4 py-3 font-mono text-body-sm text-primary"
          >
            {state.created.token}
          </code>
          <CopyTokenButton value={state.created.token} />
        </div>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-5 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          Não foi possível carregar os tokens. Recarregue a página.
        </p>
      ) : null}

      {!error && tokens.length === 0 ? (
        <p className="mt-8 rounded-xl border border-dashed border-border-prominent px-6 py-10 text-center text-body-sm text-text-secondary">
          Nenhum token criado ainda. Crie o primeiro acima.
        </p>
      ) : null}

      {tokens.length > 0 ? (
        <div className="mt-6 overflow-x-auto">
          <table className="data-table min-w-[680px]">
            <thead>
              <tr>
                <th scope="col" className="pr-3">
                  Nome
                </th>
                <th scope="col" className="pr-3">
                  Escopo
                </th>
                <th scope="col" className="pr-3">
                  Criado (UTC)
                </th>
                <th scope="col" className="pr-3">
                  Último uso (UTC)
                </th>
                <th scope="col" className="pr-3">
                  Status
                </th>
                <th scope="col">Ação</th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((token) => {
                const status = tokenStatus(token);
                return (
                  <tr key={token.id}>
                    <td className="pr-3 text-body-md font-medium text-text-primary">
                      {token.name}
                    </td>
                    <td className="pr-3">
                      <span className="chip">{SCOPE_LABELS[token.scope]}</span>
                    </td>
                    <td className="whitespace-nowrap pr-3 font-mono text-body-sm text-text-secondary">
                      {fmtTimestamp(token.createdAt)}
                    </td>
                    <td className="whitespace-nowrap pr-3 font-mono text-body-sm text-text-secondary">
                      {fmtTimestamp(token.lastUsedAt)}
                    </td>
                    <td className="pr-3">
                      {status === "active" ? (
                        <span className="chip chip-active">ativo</span>
                      ) : (
                        <span className="chip text-error">revogado</span>
                      )}
                    </td>
                    <td>
                      {status === "active" ? (
                        <RevokeTokenForm id={token.id} name={token.name} />
                      ) : (
                        <span className="whitespace-nowrap font-mono text-body-sm text-text-secondary">
                          {fmtTimestamp(token.revokedAt)}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
