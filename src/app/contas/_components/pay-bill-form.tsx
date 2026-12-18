"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { Bill } from "@/lib/domain/schemas";
import { formatCents, formatCentsRange } from "@/lib/format/currency";
import {
  billNeedsAmount,
  directionForKind,
  INITIAL_PAY_BILL_ACTION_STATE,
  type PayAccountOption,
  type PayBillActionState,
  type PayCategoryOption,
  paidStatusForKind,
  payVerb,
} from "../_lib/pay";
import { payBillAction } from "../actions";

interface PayBillFormProps {
  bill: Bill;
  accounts: PayAccountOption[];
  categories: PayCategoryOption[];
  today: string;
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-body-sm text-error">
      {message}
    </p>
  );
}

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="btn-primary tap-target whitespace-nowrap"
      disabled={pending}
      aria-busy={pending}
      data-pay-submit
    >
      {pending ? "Registrando…" : label}
    </button>
  );
}

/**
 * Inline "Pagar"/"Receber" disclosure for one `aberto` bill. The action runs
 * under the cookie session; the form only collects account, date, optional
 * amount (required for estimate/range bills) and optional category.
 */
export function PayBillForm({ bill, accounts, categories, today }: PayBillFormProps) {
  const [state, formAction] = useActionState<PayBillActionState, FormData>(
    payBillAction,
    INITIAL_PAY_BILL_ACTION_STATE,
  );

  const verb = payVerb(bill.kind);
  const direction = directionForKind(bill.kind);
  const needsAmount = billNeedsAmount(bill);
  const categoriesForDirection = categories.filter(
    (category) => category.direction === direction,
  );
  const fieldError = (field: string) => state.fieldErrors?.[field];
  const idPrefix = `pay-${bill.id}`;

  return (
    <details className="mt-1 sm:mt-0" data-pay-bill={bill.id} data-pay-kind={bill.kind}>
      <summary className="btn-secondary tap-target inline-flex cursor-pointer list-none whitespace-nowrap [&::-webkit-details-marker]:hidden">
        {verb}
      </summary>
      <form
        action={formAction}
        className="mt-2 grid gap-4 rounded-xl border border-border-subtle bg-surface-overlay p-4 sm:w-[26rem] sm:text-left"
      >
        <input type="hidden" name="billId" value={bill.id} />
        <p className="text-body-sm text-text-secondary">
          {verb} <span className="text-text-primary">{bill.description}</span> (
          {formatCentsRange(bill.amountMinCents, bill.amountMaxCents)}). Vai gerar{" "}
          {direction === "out" ? "uma saída" : "uma entrada"} no valor{" "}
          {needsAmount ? "informado" : formatCents(bill.amountMinCents)} e marcar como{" "}
          {paidStatusForKind(bill.kind)}.
          {bill.recurrence === "monthly" && bill.dueOn
            ? " A próxima ocorrência mensal será criada."
            : ""}
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${idPrefix}-account`} className="field-label">
              Conta
            </label>
            <select
              id={`${idPrefix}-account`}
              name="accountId"
              required
              defaultValue=""
              className="field"
              aria-invalid={fieldError("accountId") ? true : undefined}
              aria-describedby={
                fieldError("accountId") ? `${idPrefix}-account-error` : undefined
              }
            >
              <option value="">Selecione a conta</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                  {account.isActive ? "" : " (inativa)"}
                </option>
              ))}
            </select>
            <FieldError
              id={`${idPrefix}-account-error`}
              message={fieldError("accountId")}
            />
          </div>

          <div>
            <label htmlFor={`${idPrefix}-occurred-on`} className="field-label">
              Data
            </label>
            <input
              id={`${idPrefix}-occurred-on`}
              name="occurredOn"
              type="date"
              required
              defaultValue={today}
              className="field"
              aria-invalid={fieldError("occurredOn") ? true : undefined}
              aria-describedby={
                fieldError("occurredOn") ? `${idPrefix}-occurred-on-error` : undefined
              }
            />
            <FieldError
              id={`${idPrefix}-occurred-on-error`}
              message={fieldError("occurredOn")}
            />
          </div>

          {needsAmount ? (
            <div>
              <label htmlFor={`${idPrefix}-amount`} className="field-label">
                Valor (R$)
              </label>
              <input
                id={`${idPrefix}-amount`}
                name="amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                required
                placeholder={
                  bill.amountMinCents === bill.amountMaxCents
                    ? formatCents(bill.amountMinCents)
                    : `${formatCents(bill.amountMinCents)} – ${formatCents(
                        bill.amountMaxCents,
                      )}`
                }
                className="field tabular-nums"
                aria-invalid={fieldError("amount") ? true : undefined}
                aria-describedby={
                  fieldError("amount") ? `${idPrefix}-amount-error` : undefined
                }
              />
              <FieldError
                id={`${idPrefix}-amount-error`}
                message={fieldError("amount")}
              />
            </div>
          ) : (
            <div>
              <p className="field-label">Valor</p>
              <p className="field flex items-center text-body-sm font-semibold tabular-nums text-text-primary">
                {formatCents(bill.amountMinCents)}
              </p>
            </div>
          )}

          <div>
            <label htmlFor={`${idPrefix}-category`} className="field-label">
              Categoria (opcional)
            </label>
            <select
              id={`${idPrefix}-category`}
              name="categoryId"
              defaultValue=""
              className="field"
              aria-invalid={fieldError("categoryId") ? true : undefined}
              aria-describedby={
                fieldError("categoryId") ? `${idPrefix}-category-error` : undefined
              }
            >
              <option value="">Sem categoria</option>
              {categoriesForDirection.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                  {category.isActive ? "" : " (inativa)"}
                </option>
              ))}
            </select>
            <FieldError
              id={`${idPrefix}-category-error`}
              message={fieldError("categoryId")}
            />
          </div>
        </div>

        {state.message ? (
          <p
            role="alert"
            className="rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
          >
            {state.message}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton label={`Confirmar ${verb.toLowerCase()}`} />
        </div>
      </form>
    </details>
  );
}
