"use client";

import { formatCents } from "@/lib/format/currency";
import { ARROZ_OPTIONS, type PrevisaoSelection } from "../selection";

/**
 * Scenario toggles. They only choose WHICH precomputed domain scenario is
 * shown; no total is calculated in the browser.
 */
export function ScenarioToggles({
  selection,
  onChange,
  hasArroz,
  hasAdvogado,
  activeLabel,
  deltaCents,
}: {
  selection: PrevisaoSelection;
  onChange: (next: PrevisaoSelection) => void;
  hasArroz: boolean;
  hasAdvogado: boolean;
  activeLabel: string;
  deltaCents: number;
}) {
  return (
    <section className="card" aria-labelledby="scenario-heading">
      <p className="label-mono">cenários</p>
      <h2 id="scenario-heading" className="mt-2 text-headline-sm">
        E se…?
      </h2>

      <div className="mt-6 flex flex-col gap-5">
        {hasArroz ? (
          <fieldset className="border-0 p-0">
            <legend className="field-label">Arroz + flocão (só se faltar)</legend>
            <div className="flex flex-wrap gap-2">
              {ARROZ_OPTIONS.map((option) => {
                const active = selection.arroz === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    className={`chip tap-target ${active ? "chip-active" : ""}`}
                    onClick={() => onChange({ ...selection, arroz: option.value })}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ) : null}

        {hasAdvogado ? (
          <fieldset className="border-0 p-0">
            <legend className="field-label">Advogado vencido em 10/12</legend>
            <div>
              <button
                type="button"
                aria-pressed={selection.advogado}
                className={`chip tap-target ${selection.advogado ? "chip-active" : ""}`}
                onClick={() => onChange({ ...selection, advogado: !selection.advogado })}
              >
                {selection.advogado
                  ? "Descontar advogado R$ 1.600,00"
                  : "Pagar advogado R$ 1.600,00 (fora do golden)"}
              </button>
            </div>
          </fieldset>
        ) : null}
      </div>

      <p className="mt-5 text-body-sm text-text-secondary">
        Cenário ativo: <span className="text-text-primary">{activeLabel}</span>
        {deltaCents !== 0 ? (
          <>
            {" "}
            · ajuste no dinheiro:{" "}
            <span className="font-semibold tabular-nums text-text-primary">
              {deltaCents < 0 ? "−" : "+"} {formatCents(Math.abs(deltaCents))}
            </span>
          </>
        ) : (
          " · número de referência (golden)"
        )}
      </p>
    </section>
  );
}
