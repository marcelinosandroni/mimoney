import type { ConfigAccount } from "../_lib/queries";
import { ACCOUNT_KIND_LABELS } from "../_lib/schema";
import { updateAccountFormAction } from "../actions";

function kindLabel(kind: string): string {
  return ACCOUNT_KIND_LABELS[kind] ?? kind;
}

function accountHint(account: ConfigAccount): string {
  const parts: string[] = [];
  if (account.institution) parts.push(account.institution);
  if (account.cardMask) parts.push(`•••• ${account.cardMask}`);
  if (!account.isActive) parts.push("inativa");
  return parts.join(" · ");
}

/**
 * `/config` — accounts section. Each row edits only `name`, `usable` and
 * `outside_balance` through a Server Action under RLS; nothing else on the
 * account row is touched.
 */
export function AccountsPanel({
  accounts,
  error,
}: {
  accounts: ConfigAccount[];
  error: boolean;
}) {
  return (
    <section id="contas" className="card scroll-mt-20" aria-labelledby="contas-heading">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="label-mono">contas e carteiras</p>
          <h2 id="contas-heading" className="mt-1 text-headline-sm">
            Contas
          </h2>
        </div>
        <p className="label-mono">
          {accounts.length} {accounts.length === 1 ? "conta" : "contas"}
        </p>
      </div>
      <p className="mt-2 max-w-2xl text-body-sm text-text-secondary">
        Renomeie a conta ou mude os sinalizadores de saldo. “Usável” indica que a conta
        entra no disponível; “Fora do saldo” mantém o saldo dela fora do total (ex.:
        cartão POD). O restante do cadastro não é alterado.
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-sm border border-error/40 bg-error/10 px-3 py-2 text-body-sm text-error"
        >
          Não foi possível carregar as contas. Recarregue a página.
        </p>
      ) : null}

      {!error && accounts.length === 0 ? (
        <p className="mt-6 rounded-md border border-dashed border-border-prominent px-4 py-6 text-center text-body-sm text-text-secondary">
          Nenhuma conta cadastrada.
        </p>
      ) : null}

      {accounts.length > 0 ? (
        <ul className="mt-4 flex flex-col gap-3">
          {accounts.map((account) => {
            const hint = accountHint(account);
            return (
              <li
                key={account.id}
                className="rounded-md border border-border-subtle bg-surface-overlay p-3"
              >
                <form
                  action={updateAccountFormAction}
                  className="grid gap-3 lg:grid-cols-12 lg:items-end"
                >
                  <input type="hidden" name="id" value={account.id} />

                  <div className="lg:col-span-5">
                    <label htmlFor={`account-name-${account.id}`} className="field-label">
                      Nome
                    </label>
                    <input
                      id={`account-name-${account.id}`}
                      name="name"
                      type="text"
                      required
                      maxLength={60}
                      defaultValue={account.name}
                      className="field"
                      autoComplete="off"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 lg:col-span-2 lg:pb-2">
                    <span className="chip chip-active">{kindLabel(account.kind)}</span>
                    {hint ? (
                      <span className="font-mono text-body-sm text-text-secondary">
                        {hint}
                      </span>
                    ) : null}
                  </div>

                  <div className="lg:col-span-2">
                    <label
                      htmlFor={`account-usable-${account.id}`}
                      className="field-label"
                    >
                      Usável no saldo
                    </label>
                    <select
                      id={`account-usable-${account.id}`}
                      name="usable"
                      defaultValue={account.usable ? "true" : "false"}
                      className="field font-mono text-body-sm"
                    >
                      <option value="true">Sim</option>
                      <option value="false">Não</option>
                    </select>
                  </div>

                  <div className="lg:col-span-2">
                    <label
                      htmlFor={`account-outside-${account.id}`}
                      className="field-label"
                    >
                      Fora do saldo
                    </label>
                    <select
                      id={`account-outside-${account.id}`}
                      name="outside_balance"
                      defaultValue={account.outsideBalance ? "true" : "false"}
                      className="field font-mono text-body-sm"
                    >
                      <option value="false">Não</option>
                      <option value="true">Sim</option>
                    </select>
                  </div>

                  <div className="lg:col-span-1">
                    <button
                      type="submit"
                      className="btn-secondary tap-target px-3 text-body-sm"
                    >
                      Salvar
                    </button>
                  </div>
                </form>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
