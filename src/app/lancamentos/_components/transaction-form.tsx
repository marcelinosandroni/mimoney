"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { centsToInput } from "../_lib/format";
import {
  INITIAL_TRANSACTION_ACTION_STATE,
  type TransactionActionState,
} from "../_lib/schema";
import { createTransactionAction, updateTransactionAction } from "../actions";

export interface TransactionFormAccount {
  id: string;
  name: string;
  isActive: boolean;
}

export interface TransactionFormCategory {
  id: string;
  name: string;
  direction: "in" | "out";
  isActive: boolean;
}

export interface EditableTransaction {
  id: string;
  occurredOn: string;
  accountId: string;
  direction: "in" | "out";
  amountCents: number;
  categoryId: string | null;
  description: string;
  detail: string | null;
  isRefund: boolean;
}

interface TransactionFormProps {
  mode: "create" | "edit";
  accounts: TransactionFormAccount[];
  categories: TransactionFormCategory[];
  transaction?: EditableTransaction;
  defaultOccurredOn: string;
  cancelHref?: string;
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-body-sm text-error">
      {message}
    </p>
  );
}

function SubmitButton({ editing }: { editing: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="btn-primary tap-target"
      disabled={pending}
      aria-busy={pending}
    >
      {pending ? "Salvando…" : editing ? "Salvar alterações" : "Criar lançamento"}
    </button>
  );
}

/**
 * Create/edit form (client only for `useActionState` + pending state). All
 * validation and persistence happen in the Server Actions; money is typed as
 * pt-BR text and converted to integer cents by `parseTransactionForm`.
 */
export function TransactionForm({
  mode,
  accounts,
  categories,
  transaction,
  defaultOccurredOn,
  cancelHref = "/lancamentos",
}: TransactionFormProps) {
  const editing = mode === "edit" && transaction !== undefined;
  const action = editing ? updateTransactionAction : createTransactionAction;
  const [state, formAction] = useActionState<TransactionActionState, FormData>(
    action,
    INITIAL_TRANSACTION_ACTION_STATE,
  );

  const fieldError = (field: string) => state.fieldErrors?.[field];
  const isRefund = editing ? transaction.isRefund : false;
  const occurredOn = editing ? transaction.occurredOn : defaultOccurredOn;
  const direction = editing ? transaction.direction : "out";
  const description = editing ? transaction.description : "";
  const detail = editing ? (transaction.detail ?? "") : "";
  const amount = editing ? centsToInput(transaction.amountCents) : "";
  const accountId = editing ? transaction.accountId : "";
  const categoryId = editing ? (transaction.categoryId ?? "") : "";

  const categoriesIn = categories.filter((category) => category.direction === "in");
  const categoriesOut = categories.filter((category) => category.direction === "out");

  return (
    <section id="formulario" className="card scroll-mt-20" aria-labelledby="form-heading">
      <p className="label-mono">{editing ? "editar" : "novo"}</p>
      <h2 id="form-heading" className="mt-2 text-headline-sm">
        {editing ? "Editar lançamento" : "Novo lançamento"}
      </h2>

      {editing ? (
        <p className="mt-4 rounded-lg border border-border-subtle bg-surface-overlay/60 px-4 py-3 text-body-sm text-text-secondary">
          Editando <span className="text-text-primary">{transaction.description}</span>.{" "}
          {isRefund
            ? "Este lançamento está marcado como estorno: a direção fica fixa em entrada."
            : "Estorno e transferência não são alterados por aqui."}
        </p>
      ) : (
        <p className="mt-3 text-body-md text-text-secondary">
          O valor entra em reais, como no extrato (ex.: 1.234,56). Estornos e
          transferências são criados pelos fluxos próprios.
        </p>
      )}

      <form action={formAction} className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {editing ? <input type="hidden" name="id" value={transaction.id} /> : null}

        <div>
          <label htmlFor="tx-occurred-on" className="field-label">
            Data
          </label>
          <input
            id="tx-occurred-on"
            name="occurredOn"
            type="date"
            required
            defaultValue={occurredOn}
            className="field"
            aria-invalid={fieldError("occurredOn") ? true : undefined}
            aria-describedby={
              fieldError("occurredOn") ? "tx-occurred-on-error" : undefined
            }
          />
          <FieldError id="tx-occurred-on-error" message={fieldError("occurredOn")} />
        </div>

        <div>
          <label htmlFor="tx-account" className="field-label">
            Conta
          </label>
          <select
            id="tx-account"
            name="accountId"
            required
            defaultValue={accountId}
            className="field"
            aria-invalid={fieldError("accountId") ? true : undefined}
            aria-describedby={fieldError("accountId") ? "tx-account-error" : undefined}
          >
            <option value="">Selecione a conta</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
                {account.isActive ? "" : " (inativa)"}
              </option>
            ))}
          </select>
          <FieldError id="tx-account-error" message={fieldError("accountId")} />
        </div>

        <div>
          <label htmlFor="tx-amount" className="field-label">
            Valor (R$)
          </label>
          <input
            id="tx-amount"
            name="amount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            required
            placeholder="0,00"
            defaultValue={amount}
            className="field tabular-nums"
            aria-invalid={fieldError("amount") ? true : undefined}
            aria-describedby={fieldError("amount") ? "tx-amount-error" : undefined}
          />
          <FieldError id="tx-amount-error" message={fieldError("amount")} />
        </div>

        <div>
          <label htmlFor="tx-direction" className="field-label">
            Direção
          </label>
          {isRefund ? (
            <>
              <input type="hidden" name="direction" value="in" />
              <p
                id="tx-direction"
                className="field flex items-center text-body-sm font-semibold tabular-nums text-primary"
              >
                Entrada (estorno)
              </p>
            </>
          ) : (
            <select
              id="tx-direction"
              name="direction"
              defaultValue={direction}
              className="field"
              aria-invalid={fieldError("direction") ? true : undefined}
              aria-describedby={
                fieldError("direction") ? "tx-direction-error" : undefined
              }
            >
              <option value="out">Saída</option>
              <option value="in">Entrada</option>
            </select>
          )}
          <FieldError id="tx-direction-error" message={fieldError("direction")} />
        </div>

        <div>
          <label htmlFor="tx-category" className="field-label">
            Categoria
          </label>
          <select
            id="tx-category"
            name="categoryId"
            defaultValue={categoryId}
            className="field"
            aria-invalid={fieldError("categoryId") ? true : undefined}
            aria-describedby={fieldError("categoryId") ? "tx-category-error" : undefined}
          >
            <option value="">Sem categoria</option>
            <optgroup label="Entradas">
              {categoriesIn.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                  {category.isActive ? "" : " (inativa)"}
                </option>
              ))}
            </optgroup>
            <optgroup label="Saídas">
              {categoriesOut.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                  {category.isActive ? "" : " (inativa)"}
                </option>
              ))}
            </optgroup>
          </select>
          <FieldError id="tx-category-error" message={fieldError("categoryId")} />
        </div>

        <div>
          <label htmlFor="tx-description" className="field-label">
            Descrição
          </label>
          <input
            id="tx-description"
            name="description"
            type="text"
            required
            maxLength={200}
            autoComplete="off"
            placeholder="Ex.: Supermercado, Salário, Pix para…"
            defaultValue={description}
            className="field"
            aria-invalid={fieldError("description") ? true : undefined}
            aria-describedby={
              fieldError("description") ? "tx-description-error" : undefined
            }
          />
          <FieldError id="tx-description-error" message={fieldError("description")} />
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="tx-detail" className="field-label">
            Detalhe (opcional)
          </label>
          <input
            id="tx-detail"
            name="detail"
            type="text"
            maxLength={240}
            autoComplete="off"
            placeholder="Observação curta sobre o lançamento"
            defaultValue={detail}
            className="field"
          />
          <FieldError id="tx-detail-error" message={fieldError("detail")} />
        </div>

        {state.message ? (
          <p
            role="alert"
            className="sm:col-span-2 lg:col-span-3 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
          >
            {state.message}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-3">
          <SubmitButton editing={editing} />
          {editing ? (
            <a href={cancelHref} className="btn-secondary tap-target">
              Cancelar
            </a>
          ) : null}
        </div>
      </form>
    </section>
  );
}
