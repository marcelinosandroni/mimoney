/**
 * Previsão view model (TASK-5.1) — pure projection over the domain forecast.
 *
 * No business rule lives here: `computeForecast` (from `lib/domain/forecast.ts`)
 * decides starting cash, counted bills, salary, scenarios and card loads. This
 * module only runs the domain once per toggle combination and slices the result
 * into shapes the server-rendered UI can draw (waterfall bars, daily table).
 */

import type { BalanceAccount, BalanceTransaction } from "@/lib/domain/balance";
import {
  computeForecast,
  type ForecastLine,
  type ForecastSalary,
  type ForecastScenario,
} from "@/lib/domain/forecast";
import type { Bill } from "@/lib/domain/schemas";
import {
  type ArrozChoice,
  BASE_SELECTION,
  PREVISAO_COMBINATIONS,
  type PrevisaoSelection,
  selectionKey,
} from "./selection";

/** Golden anchor date of the ledger snapshot (same as the dashboard period end). */
export const PREVISAO_AS_OF = "2026-12-18";
export const PREVISAO_HORIZON = "2026-12-31";

/** Bills referenced by scenario toggles — only offered when present in `bills`. */
const ARROZ_BILL_ID = "comida-base";
const ADVOGADO_BILL_ID = "advogado-1600";

const ARROZ_SCENARIO_CENTS: Record<Exclude<ArrozChoice, "none">, number> = {
  "60": 6_000,
  "100": 10_000,
};

export interface PrevisaoInput {
  asOfDate?: string;
  horizonDate?: string;
  balance: {
    accounts: readonly BalanceAccount[];
    transactions: readonly BalanceTransaction[];
  };
  bills: readonly Bill[];
  salary?: ForecastSalary;
}

export type WaterfallKind = "base" | "out" | "in" | "card" | "total";
export type WaterfallDirection = "start" | "up" | "down" | "end";

export interface WaterfallBar {
  key: string;
  label: string;
  kind: WaterfallKind;
  /** Geometry: segment spans [startCents, endCents] from zero on the shared scale. */
  startCents: number;
  endCents: number;
  /** Signed display magnitude (always >= 0; the sign comes from direction). */
  amountCents: number;
  direction: WaterfallDirection;
}

export interface PrevisaoScenarioView {
  key: string;
  arroz: ArrozChoice;
  advogado: boolean;
  label: string;
  disponivelHojeCents: number;
  dinheiroFinalCents: number;
  cartoes: { va: number; pod: number };
  totalCents: number;
  /** Difference vs. the base cash forecast (negative = extra outflow). */
  deltaCents: number;
  entradasPeriodoCents: number;
  /** Base outflows plus the active scenario's outflow (when negative delta). */
  saidasPeriodoCents: number;
  linhas: ForecastLine[];
  waterfall: WaterfallBar[];
}

export interface PrevisaoView {
  asOfDate: string;
  horizonDate: string;
  baseKey: string;
  hasArroz: boolean;
  hasAdvogado: boolean;
  views: PrevisaoScenarioView[];
}

function scenarioFor(selection: PrevisaoSelection): {
  scenario: ForecastScenario | null;
  label: string;
} {
  if (selection.arroz === "none" && !selection.advogado) {
    return { scenario: null, label: "Cenário base (golden)" };
  }
  const addBills: { billId: string; amountCents?: number }[] = [];
  const labels: string[] = [];
  if (selection.arroz !== "none") {
    addBills.push({
      billId: ARROZ_BILL_ID,
      amountCents: ARROZ_SCENARIO_CENTS[selection.arroz],
    });
    labels.push(`Se faltar arroz/flocão (−R$ ${selection.arroz})`);
  }
  if (selection.advogado) {
    addBills.push({ billId: ADVOGADO_BILL_ID });
    labels.push("Se pagar o advogado vencido (fora do golden)");
  }
  return {
    scenario: { id: selectionKey(selection), label: labels.join(" + "), addBills },
    label: labels.join(" + "),
  };
}

/**
 * Every opt-in scenario that exists in the ledger, always passed to the domain
 * so it keeps them OUT of the base forecast (forecast.ts excludes any bill
 * referenced by a scenario from the base and only adds it to its own result).
 */
function optInScenarioDefs(hasArroz: boolean, hasAdvogado: boolean): ForecastScenario[] {
  const defs: ForecastScenario[] = [];
  if (hasArroz) {
    for (const choice of ["60", "100"] as const) {
      defs.push({
        id: `opt-arroz-${choice}`,
        label: `Se faltar arroz/flocão (−R$ ${choice})`,
        addBills: [{ billId: ARROZ_BILL_ID, amountCents: ARROZ_SCENARIO_CENTS[choice] }],
      });
    }
  }
  if (hasAdvogado) {
    defs.push({
      id: "opt-advogado",
      label: "Se pagar o advogado vencido (fora do golden)",
      addBills: [{ billId: ADVOGADO_BILL_ID }],
    });
  }
  return defs;
}

function selectionAvailable(selection: PrevisaoSelection, billIds: Set<string>): boolean {
  if (selection.arroz !== "none" && !billIds.has(ARROZ_BILL_ID)) return false;
  if (selection.advogado && !billIds.has(ADVOGADO_BILL_ID)) return false;
  return true;
}

interface WaterfallInput {
  disponivelCents: number;
  entradasCents: number;
  saidasCents: number;
  dinheiroFinalCents: number;
  vaCents: number;
  podCents: number;
  totalCents: number;
}

function buildWaterfall(input: WaterfallInput): WaterfallBar[] {
  const afterOut = input.disponivelCents - input.saidasCents;
  const cardStart = input.dinheiroFinalCents;
  const vaStart = cardStart + input.vaCents;
  const vaEnd = vaStart;
  const podEnd = vaStart + input.podCents;
  return [
    {
      key: "disponivel",
      label: "Disponível hoje",
      kind: "base",
      startCents: 0,
      endCents: Math.max(0, input.disponivelCents),
      amountCents: input.disponivelCents,
      direction: "start",
    },
    {
      key: "saidas",
      label: "Saídas no período",
      kind: "out",
      startCents: Math.max(0, Math.min(input.disponivelCents, afterOut)),
      endCents: Math.max(0, Math.max(input.disponivelCents, afterOut)),
      amountCents: input.saidasCents,
      direction: "down",
    },
    {
      key: "entradas",
      label: "Entradas no período",
      kind: "in",
      startCents: Math.max(0, Math.min(afterOut, input.dinheiroFinalCents)),
      endCents: Math.max(0, Math.max(afterOut, input.dinheiroFinalCents)),
      amountCents: input.entradasCents,
      direction: afterOut <= input.dinheiroFinalCents ? "up" : "down",
    },
    {
      key: "dinheiro",
      label: "Dinheiro final",
      kind: "base",
      startCents: 0,
      endCents: Math.max(0, input.dinheiroFinalCents),
      amountCents: input.dinheiroFinalCents,
      direction: "end",
    },
    {
      key: "va",
      label: "VA (cartão)",
      kind: "card",
      startCents: Math.max(0, cardStart),
      endCents: Math.max(0, vaEnd),
      amountCents: input.vaCents,
      direction: "up",
    },
    {
      key: "pod",
      label: "POD (cartão)",
      kind: "card",
      startCents: Math.max(0, vaEnd),
      endCents: Math.max(0, podEnd),
      amountCents: input.podCents,
      direction: "up",
    },
    {
      key: "total",
      label: "Total previsto",
      kind: "total",
      startCents: 0,
      endCents: Math.max(0, input.totalCents),
      amountCents: input.totalCents,
      direction: "end",
    },
  ];
}

/**
 * Runs `computeForecast` once per toggle combination and returns ready-to-draw
 * views. Throws if the domain's own totals are not internally consistent.
 */
export function buildPrevisaoView(input: PrevisaoInput): PrevisaoView {
  const asOfDate = input.asOfDate ?? PREVISAO_AS_OF;
  const horizonDate = input.horizonDate ?? PREVISAO_HORIZON;
  const billIds = new Set(input.bills.map((bill) => bill.id));
  const hasArroz = billIds.has(ARROZ_BILL_ID);
  const hasAdvogado = billIds.has(ADVOGADO_BILL_ID);

  const optInDefs = optInScenarioDefs(hasArroz, hasAdvogado);

  const views: PrevisaoScenarioView[] = [];
  for (const selection of PREVISAO_COMBINATIONS) {
    if (!selectionAvailable(selection, billIds)) continue;
    const { scenario, label } = scenarioFor(selection);
    const forecast = computeForecast({
      asOfDate,
      horizonDate,
      balance: input.balance,
      bills: input.bills,
      ...(input.salary ? { salary: input.salary } : {}),
      scenarios: scenario ? [...optInDefs, scenario] : optInDefs,
    });

    const selected = scenario
      ? forecast.cenarios.find((candidate) => candidate.id === scenario.id)
      : undefined;
    if (scenario && !selected) {
      throw new Error(`forecast did not return scenario ${scenario.id}`);
    }
    const dinheiroFinalCents =
      selected?.dinheiroFinalCents ?? forecast.dinheiroFinalCents;
    const totalCents = selected?.totalCents ?? forecast.totalCents;
    const deltaCents = selected?.deltaCents ?? 0;

    const entradasBase = forecast.linhas.reduce(
      (sum, line) => sum + line.entradasCents,
      0,
    );
    const saidasBase = forecast.linhas.reduce((sum, line) => sum + line.saidasCents, 0);
    const entradasPeriodoCents = entradasBase + (deltaCents > 0 ? deltaCents : 0);
    const saidasPeriodoCents = saidasBase + (deltaCents < 0 ? -deltaCents : 0);

    // Domain consistency: start + entries - exits must land on the final cash.
    if (
      forecast.disponivelHojeCents + entradasPeriodoCents - saidasPeriodoCents !==
      dinheiroFinalCents
    ) {
      throw new Error(
        `previsao view diverged from domain for scenario ${selectionKey(selection)}`,
      );
    }
    if (dinheiroFinalCents + forecast.cartoes.va + forecast.cartoes.pod !== totalCents) {
      throw new Error(
        `previsao cards do not add up for scenario ${selectionKey(selection)}`,
      );
    }

    views.push({
      key: selectionKey(selection),
      arroz: selection.arroz,
      advogado: selection.advogado,
      label,
      disponivelHojeCents: forecast.disponivelHojeCents,
      dinheiroFinalCents,
      cartoes: { va: forecast.cartoes.va, pod: forecast.cartoes.pod },
      totalCents,
      deltaCents,
      entradasPeriodoCents,
      saidasPeriodoCents,
      linhas: forecast.linhas,
      waterfall: buildWaterfall({
        disponivelCents: forecast.disponivelHojeCents,
        entradasCents: entradasPeriodoCents,
        saidasCents: saidasPeriodoCents,
        dinheiroFinalCents,
        vaCents: forecast.cartoes.va,
        podCents: forecast.cartoes.pod,
        totalCents,
      }),
    });
  }

  const baseKey = selectionKey(BASE_SELECTION);
  if (!views.some((view) => view.key === baseKey)) {
    throw new Error("previsao view is missing the base scenario");
  }

  return { asOfDate, horizonDate, baseKey, hasArroz, hasAdvogado, views };
}
