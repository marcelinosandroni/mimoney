import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildPrevisaoView,
  PREVISAO_AS_OF,
  PREVISAO_HORIZON,
  type PrevisaoView,
} from "@/app/previsao/forecast-view";
import {
  BASE_SELECTION,
  PREVISAO_COMBINATIONS,
  selectionKey,
} from "@/app/previsao/selection";
import type { BalanceAccount, BalanceTransaction } from "@/lib/domain/balance";
import { parseContasCsv } from "@/lib/domain/bills";
import { computePayroll } from "@/lib/domain/payroll";
import type { Bill } from "@/lib/domain/schemas";

const FIXTURES = resolve(
  fileURLToPath(new URL("../fixtures/financeiro/", import.meta.url)),
);

interface SaldosFixture {
  caixa: number;
  c6: number;
  cartoes: Record<string, number>;
  nao_usaveis: Record<string, { valor: number }>;
  liquidez_diaria: { valor: number };
}

const saldos = JSON.parse(
  readFileSync(resolve(FIXTURES, "saldos.json"), "utf8"),
) as SaldosFixture;

function toCents(reais: number): number {
  return Math.round(reais * 100);
}

function fixtureLedger(): {
  accounts: BalanceAccount[];
  transactions: BalanceTransaction[];
} {
  const pod = saldos.nao_usaveis["7059"];
  const accounts: BalanceAccount[] = [
    {
      id: "caixa",
      name: "Caixa",
      kind: "cash",
      usable: true,
      outside_balance: false,
      opening_cents: toCents(saldos.caixa),
    },
    {
      id: "c6",
      name: "C6",
      kind: "bank",
      usable: true,
      outside_balance: false,
      opening_cents: toCents(saldos.c6),
    },
    {
      id: "cdb",
      name: "CDB 100% CDI",
      kind: "liquidity",
      usable: true,
      outside_balance: false,
      opening_cents: toCents(saldos.liquidez_diaria.valor),
    },
    {
      id: "va-5011",
      name: "VA",
      kind: "card",
      usable: true,
      outside_balance: false,
      opening_cents: toCents(saldos.cartoes["5011"] ?? 0),
    },
    {
      id: "pod-7059",
      name: "POD",
      kind: "card",
      usable: false,
      outside_balance: true,
      opening_cents: toCents(pod?.valor ?? saldos.cartoes["7059"] ?? 0),
    },
  ];
  const transactions: BalanceTransaction[] = [
    {
      account_id: "caixa",
      direction: "out",
      amount_cents: 11_000,
      occurred_on: "2026-12-18",
      transfer_id: null,
      is_refund: false,
      refund_of_id: null,
    },
  ];
  return { accounts, transactions };
}

function fixtureBills(): Bill[] {
  const bills = parseContasCsv(readFileSync(resolve(FIXTURES, "contas.csv"), "utf8"));
  return bills.map((bill) =>
    bill.id === "galinhas-jean"
      ? { ...bill, status: "pago" as const, paidTransactionId: "tx-galinhas-jean" }
      : bill,
  );
}

function fixtureView(): PrevisaoView {
  const salary = computePayroll({
    grossCents: 950_000,
    valeCents: 380_000,
    dependents: 2,
    healthCents: 94_000,
    dentalCents: 2_121,
  });
  return buildPrevisaoView({
    balance: fixtureLedger(),
    bills: fixtureBills(),
    salary: { date: "2026-12-31", netCents: salary.netCents },
  });
}

describe("previsao view (TASK-5.1)", () => {
  const view = fixtureView();
  const byKey = (key: string) => {
    const found = view.views.find((candidate) => candidate.key === key);
    if (!found) throw new Error(`missing view ${key}`);
    return found;
  };

  it("anchors the forecast on 18/12 and projects 19/12→31/12", () => {
    expect(view.asOfDate).toBe(PREVISAO_AS_OF);
    expect(view.horizonDate).toBe(PREVISAO_HORIZON);
    expect(view.hasArroz).toBe(true);
    expect(view.hasAdvogado).toBe(true);
    expect(view.views).toHaveLength(PREVISAO_COMBINATIONS.length);

    const base = byKey(selectionKey(BASE_SELECTION));
    expect(base.linhas).toHaveLength(13);
    expect(base.linhas[0]?.date).toBe("2026-12-19");
    expect(base.linhas.at(-1)?.date).toBe("2026-12-31");
    expect(base.disponivelHojeCents).toBe(189_256);
    expect(base.linhas.at(-1)?.saldoCents).toBe(391_549);
  });

  it("base golden: dinheiro 3.915,49 + cartões 4.000 = total 7.915,49", () => {
    const base = byKey("arroz-none");
    expect(base.dinheiroFinalCents).toBe(391_549);
    expect(base.cartoes).toEqual({ va: 200_000, pod: 200_000 });
    expect(base.totalCents).toBe(791_549);
    expect(base.deltaCents).toBe(0);
  });

  it("arroz toggles: −60 → 7.855,49 and −100 → 7.815,49", () => {
    const arroz60 = byKey("arroz-60");
    expect(arroz60.deltaCents).toBe(-6_000);
    expect(arroz60.dinheiroFinalCents).toBe(385_549);
    expect(arroz60.totalCents).toBe(785_549);

    const arroz100 = byKey("arroz-100");
    expect(arroz100.deltaCents).toBe(-10_000);
    expect(arroz100.dinheiroFinalCents).toBe(381_549);
    expect(arroz100.totalCents).toBe(781_549);
  });

  it("advogado toggle is outside the golden and can combine with arroz", () => {
    const advogado = byKey("arroz-none-advogado");
    expect(advogado.totalCents).toBe(631_549);
    expect(advogado.dinheiroFinalCents).toBe(231_549);

    const combined = byKey("arroz-60-advogado");
    expect(combined.deltaCents).toBe(-166_000);
    expect(combined.totalCents).toBe(625_549);
  });

  it("waterfall draws start, outflows, entries, cash, VA/POD and total on one scale", () => {
    const base = byKey("arroz-none");
    const bars = new Map(base.waterfall.map((bar) => [bar.key, bar]));
    expect(bars.get("disponivel")?.amountCents).toBe(189_256);
    expect(bars.get("saidas")?.amountCents).toBe(40_000);
    expect(bars.get("entradas")?.amountCents).toBe(242_293);
    expect(bars.get("dinheiro")?.amountCents).toBe(391_549);
    expect(bars.get("va")?.amountCents).toBe(200_000);
    expect(bars.get("pod")?.amountCents).toBe(200_000);
    expect(bars.get("total")?.amountCents).toBe(791_549);
    // Cards stack after cash; total bar spans 0..total.
    expect(bars.get("va")?.startCents).toBe(391_549);
    expect(bars.get("pod")?.startCents).toBe(591_549);
    expect(bars.get("pod")?.endCents).toBe(791_549);
    expect(bars.get("total")?.startCents).toBe(0);
    expect(bars.get("total")?.endCents).toBe(791_549);

    const arroz100 = byKey("arroz-100");
    const arrozBars = new Map(arroz100.waterfall.map((bar) => [bar.key, bar]));
    expect(arrozBars.get("saidas")?.amountCents).toBe(50_000);
    expect(arrozBars.get("dinheiro")?.amountCents).toBe(381_549);
    expect(arrozBars.get("total")?.amountCents).toBe(781_549);
  });

  it("has no VR bucket and keeps cards out of the cash lines", () => {
    const serialized = JSON.stringify(view);
    expect(serialized).not.toMatch(/vr/i);
    for (const scenario of view.views) {
      expect(Object.keys(scenario.cartoes).sort()).toEqual(["pod", "va"]);
      const saidasBase = scenario.linhas.reduce((sum, line) => sum + line.saidasCents, 0);
      // The daily lines are the base scenario; only the scenario delta moves cash.
      expect(scenario.entradasPeriodoCents).toBe(
        scenario.linhas.reduce((sum, line) => sum + line.entradasCents, 0),
      );
      expect(scenario.saidasPeriodoCents - saidasBase).toBe(
        Math.max(0, -scenario.deltaCents),
      );
      // Cash lines never include the card loads (total = cash + cards).
      expect(scenario.totalCents).toBe(scenario.dinheiroFinalCents + 400_000);
      expect(
        scenario.disponivelHojeCents +
          scenario.entradasPeriodoCents -
          scenario.saidasPeriodoCents ===
          scenario.dinheiroFinalCents,
      ).toBe(true);
    }
  });
});
