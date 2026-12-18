"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import {
  INITIAL_PAYROLL_ACTION_STATE,
  IRRF_MODE_OPTIONS,
  PAYROLL_DEFAULTS,
  type PayrollActionState,
} from "../_lib/schema";
import { savePayrollRunAction } from "../actions";

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-body-sm text-error">
      {message}
    </p>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="btn-primary tap-target"
      disabled={pending}
      aria-busy={pending}
    >
      {pending ? "Calculando…" : "Calcular e salvar"}
    </button>
  );
}

/**
 * Payroll form (client only for `useActionState` + pending state). Money is
 * typed as pt-BR text and converted to integer cents by `parsePayrollForm`;
 * the calculation and persistence happen in the Server Action, which calls
 * `lib/domain/payroll.ts#computePayroll`.
 */
export function PayrollForm({ defaultCompetence }: { defaultCompetence: string }) {
  const [state, formAction] = useActionState<PayrollActionState, FormData>(
    savePayrollRunAction,
    INITIAL_PAYROLL_ACTION_STATE,
  );

  const fieldError = (field: string) => state.fieldErrors?.[field];

  return (
    <section
      id="formulario"
      className="card scroll-mt-20"
      aria-labelledby="payroll-form-heading"
    >
      <p className="label-mono">novo cálculo</p>
      <h2 id="payroll-form-heading" className="mt-2 text-headline-sm">
        Dados do holerite
      </h2>
      <p className="mt-3 text-body-sm text-text-secondary">
        Valores em reais, como no holerite (ex.: 9.500,00). Os padrões reproduzem o
        holerite de 31/12 (bruto 9.500,00 · vale 3.800,00 · 2 dependentes · saúde 940,00 ·
        dental 21,21).
      </p>

      <form action={formAction} className="mt-6 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="payroll-competence" className="field-label">
            Competência
          </label>
          <input
            id="payroll-competence"
            name="competence"
            type="month"
            required
            defaultValue={defaultCompetence.slice(0, 7)}
            className="field tabular-nums"
            aria-invalid={fieldError("competence") ? true : undefined}
            aria-describedby={
              fieldError("competence") ? "payroll-competence-error" : undefined
            }
          />
          <FieldError id="payroll-competence-error" message={fieldError("competence")} />
        </div>

        <div>
          <label htmlFor="payroll-dependents" className="field-label">
            Dependentes
          </label>
          <input
            id="payroll-dependents"
            name="dependents"
            type="number"
            inputMode="numeric"
            min={0}
            max={20}
            step={1}
            required
            defaultValue={PAYROLL_DEFAULTS.dependents}
            className="field tabular-nums"
            aria-invalid={fieldError("dependents") ? true : undefined}
            aria-describedby={
              fieldError("dependents") ? "payroll-dependents-error" : undefined
            }
          />
          <FieldError id="payroll-dependents-error" message={fieldError("dependents")} />
        </div>

        <div>
          <label htmlFor="payroll-gross" className="field-label">
            Salário bruto (R$)
          </label>
          <input
            id="payroll-gross"
            name="gross"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            required
            placeholder="0,00"
            defaultValue={PAYROLL_DEFAULTS.gross}
            className="field tabular-nums"
            aria-invalid={fieldError("gross") ? true : undefined}
            aria-describedby={fieldError("gross") ? "payroll-gross-error" : undefined}
          />
          <FieldError id="payroll-gross-error" message={fieldError("gross")} />
        </div>

        <div>
          <label htmlFor="payroll-vale" className="field-label">
            Vale (R$)
          </label>
          <input
            id="payroll-vale"
            name="vale"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            defaultValue={PAYROLL_DEFAULTS.vale}
            className="field tabular-nums"
            aria-invalid={fieldError("vale") ? true : undefined}
            aria-describedby={fieldError("vale") ? "payroll-vale-error" : undefined}
          />
          <FieldError id="payroll-vale-error" message={fieldError("vale")} />
        </div>

        <div>
          <label htmlFor="payroll-health" className="field-label">
            Saúde (R$)
          </label>
          <input
            id="payroll-health"
            name="health"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            defaultValue={PAYROLL_DEFAULTS.health}
            className="field tabular-nums"
            aria-invalid={fieldError("health") ? true : undefined}
            aria-describedby={fieldError("health") ? "payroll-health-error" : undefined}
          />
          <FieldError id="payroll-health-error" message={fieldError("health")} />
        </div>

        <div>
          <label htmlFor="payroll-dental" className="field-label">
            Dental (R$)
          </label>
          <input
            id="payroll-dental"
            name="dental"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            defaultValue={PAYROLL_DEFAULTS.dental}
            className="field tabular-nums"
            aria-invalid={fieldError("dental") ? true : undefined}
            aria-describedby={fieldError("dental") ? "payroll-dental-error" : undefined}
          />
          <FieldError id="payroll-dental-error" message={fieldError("dental")} />
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="payroll-irrf-mode" className="field-label">
            Base do IRRF
          </label>
          <select
            id="payroll-irrf-mode"
            name="irrfMode"
            defaultValue={PAYROLL_DEFAULTS.irrfMode}
            className="field"
            aria-invalid={fieldError("irrfMode") ? true : undefined}
            aria-describedby={
              fieldError("irrfMode") ? "payroll-irrf-mode-error" : undefined
            }
          >
            {IRRF_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <FieldError id="payroll-irrf-mode-error" message={fieldError("irrfMode")} />
        </div>

        {state.message ? (
          <p
            role="alert"
            className="sm:col-span-2 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
          >
            {state.message}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pt-1 sm:col-span-2">
          <SubmitButton />
          <span className="label-mono">salva um run por competência</span>
        </div>
      </form>
    </section>
  );
}
