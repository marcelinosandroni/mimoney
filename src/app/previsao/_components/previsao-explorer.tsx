"use client";

import { useState } from "react";
import { formatCents, formatIsoDateShort } from "@/lib/format/currency";
import { KpiCard } from "@/shared/ui";
import type { PrevisaoScenarioView, PrevisaoView } from "../forecast-view";
import { BASE_SELECTION, type PrevisaoSelection, selectionKey } from "../selection";
import { CardsRow } from "./cards-row";
import { ForecastTable } from "./forecast-table";
import { ScenarioToggles } from "./scenario-toggles";
import { Waterfall } from "./waterfall";

function scenarioSub(active: PrevisaoScenarioView): string {
  if (active.deltaCents === 0) return "Dinheiro + cartões (VA 2.000 + POD 2.000)";
  return `Com cenário: ajuste de ${active.deltaCents < 0 ? "−" : "+"} ${formatCents(
    Math.abs(active.deltaCents),
  )} no dinheiro`;
}

/**
 * Client shell of `/previsao`: holds only the toggle state and picks the
 * server-precomputed domain scenario. Every number (KPIs, waterfall, table,
 * cards) is already calculated by `lib/domain/forecast.ts` on the server.
 */
export function PrevisaoExplorer({ view }: { view: PrevisaoView }) {
  const [selection, setSelection] = useState<PrevisaoSelection>(BASE_SELECTION);
  const baseView =
    view.views.find((candidate) => candidate.key === view.baseKey) ?? view.views[0];
  if (!baseView) {
    throw new Error("previsao view has no scenarios");
  }
  const active =
    view.views.find((candidate) => candidate.key === selectionKey(selection)) ?? baseView;
  const firstDate = active.linhas[0]?.date ?? view.asOfDate;
  const lastDate = active.linhas.at(-1)?.date ?? view.horizonDate;

  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="kicker">
        <span className="status-dot" aria-hidden="true" />
        previsão · {formatIsoDateShort(firstDate)}–{formatIsoDateShort(lastDate)}
      </p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        Previsão até {formatIsoDateShort(view.horizonDate)}
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
        Saldo acumulado dia a dia a partir de {formatIsoDateShort(view.asOfDate)}, com as
        contas em aberto, o salário líquido de 31/12 e os cartões VA e POD em linha
        própria. Tudo calculado pela mesma camada de domínio do dashboard e do MCP.
      </p>

      <div className="mt-10 grid gap-6 md:grid-cols-3">
        <KpiCard
          label="total 31/12"
          value={formatCents(active.totalCents)}
          sub={scenarioSub(active)}
        />
        <KpiCard
          label="dinheiro 31/12"
          value={formatCents(active.dinheiroFinalCents)}
          sub={`Disponível em ${formatIsoDateShort(view.asOfDate)}: ${formatCents(
            active.disponivelHojeCents,
          )}; cartões fora`}
        />
        <KpiCard
          label="cartões (fora do dinheiro)"
          value={formatCents(active.cartoes.va + active.cartoes.pod)}
          sub={`VA ${formatCents(active.cartoes.va)} + POD ${formatCents(active.cartoes.pod)}`}
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        <div className="min-w-0 lg:col-span-2">
          <ScenarioToggles
            selection={selection}
            onChange={setSelection}
            hasArroz={view.hasArroz}
            hasAdvogado={view.hasAdvogado}
            activeLabel={active.label}
            deltaCents={active.deltaCents}
          />
        </div>
        <div className="min-w-0 lg:col-span-3">
          <Waterfall bars={active.waterfall} />
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        <div className="min-w-0 lg:col-span-3">
          <ForecastTable
            lines={active.linhas}
            asOfDate={view.asOfDate}
            dinheiroBaseFinalCents={baseView.dinheiroFinalCents}
            deltaCents={active.deltaCents}
            scenarioLabel={active.label}
          />
        </div>
        <div className="min-w-0 lg:col-span-2">
          <CardsRow cartoes={active.cartoes} />
        </div>
      </div>
    </main>
  );
}
