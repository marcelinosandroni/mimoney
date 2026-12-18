import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { BalanceAccount, BalanceTransaction } from "@/lib/domain/balance";
import { parseContasCsv } from "@/lib/domain/bills";
import {
  CARD_LOAD_POD_CENTS,
  CARD_LOAD_VA_CENTS,
  computeForecast,
  type ForecastScenario,
} from "@/lib/domain/forecast";
import { computePayroll } from "@/lib/domain/payroll";
import type { Bill } from "@/lib/domain/schemas";

const FIXTURES = resolve(
  fileURLToPath(new URL("../fixtures/financeiro/", import.meta.url)),
);

interface SaldosFixture {
  data_base: string;
  caixa: number;
  c6: number;
  cartoes: Record<string, number>;
  nao_usaveis: Record<string, { valor: number; motivo: string }>;
  liquidez_diaria: { valor: number };
}

const saldos = JSON.parse(
  readFileSync(resolve(FIXTURES, "saldos.json"), "utf8"),
) as SaldosFixture;

/** Converts a BRL decimal from the fixture to integer cents (test-only). */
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
      card_mask: "7059",
      usable: false,
      outside_balance: true,
      opening_cents: toCents(pod?.valor ?? saldos.cartoes["7059"] ?? 0),
    },
  ];

  // 18/12 110.00 paid to Jean Carlos (galinhas) from caixa, per saldos.json.
  const transactions: BalanceTransaction[] = [
    {
      account_id: "caixa",
      direction: "out",
      amount_cents: 11000,
      occurred_on: "2026-12-18",
      transfer_id: null,
      is_refund: false,
      refund_of_id: null,
    },
  ];

  return { accounts, transactions };
}

/**
 * Fixture bills from `contas.csv` with the §3.14 reconciliation applied: the
 * 18/12 extract already paid `galinhas-jean` (R$ 110,00), so the import marks
 * it `pago` with `paidTransactionId` — the forecast then never counts it twice.
 */
function fixtureBills(): Bill[] {
  const bills = parseContasCsv(readFileSync(resolve(FIXTURES, "contas.csv"), "utf8"));
  expect(bills).toHaveLength(37);
  return bills.map((bill) =>
    bill.id === "galinhas-jean"
      ? {
          ...bill,
          status: "pago" as const,
          paidTransactionId: "tx-galinhas-jean-2026-12-18",
        }
      : bill,
  );
}

const PAYSLIP_31_12 = {
  grossCents: 950_000,
  valeCents: 380_000,
  dependents: 2,
  healthCents: 94_000,
  dentalCents: 2_121,
} as const;

const SCENARIOS: ForecastScenario[] = [
  {
    id: "arroz-60",
    label: "Se faltar arroz/flocão (−R$ 60)",
    addBills: [{ billId: "comida-base", amountCents: 6_000 }],
  },
  {
    id: "arroz-100",
    label: "Se faltar arroz/flocão (−R$ 100)",
    addBills: [{ billId: "comida-base", amountCents: 10_000 }],
  },
  {
    // §3.15: outside the golden number, only reachable as a togglable scenario.
    id: "advogado",
    label: "Se pagar o advogado vencido (fora do golden)",
    addBills: [{ billId: "advogado-1600" }],
  },
];

describe("computeForecast — previsão 31/12 (fixtures)", () => {
  const salary = computePayroll(PAYSLIP_31_12);
  const result = computeForecast({
    asOfDate: "2026-12-18",
    balance: fixtureLedger(),
    bills: fixtureBills(),
    salary: { date: "2026-12-31", netCents: salary.netCents },
    scenarios: SCENARIOS,
  });

  it("reuses payroll for the R$ 2.422,93 net salary", () => {
    expect(salary.netCents).toBe(242_293);
  });

  it("dinheiro 31/12 = R$ 3.915,49 (1.892,56 − 200 porco − 200 gado + 2.422,93)", () => {
    expect(result.disponivelHojeCents).toBe(189_256);
    expect(result.dinheiroFinalCents).toBe(391_549);
    expect(result.dinheiroFinalCents).toBe(189_256 - 20_000 - 20_000 + 242_293);
    expect(result.horizonDate).toBe("2026-12-31");
  });

  it("cartões em bucket próprio: VA 2.000 + POD 2.000, sem VR e sem POD 26,81", () => {
    expect(result.cartoes).toEqual({ va: 200_000, pod: 200_000 });
    expect(result.cartoes.va).toBe(CARD_LOAD_VA_CENTS);
    expect(result.cartoes.pod).toBe(CARD_LOAD_POD_CENTS);
    expect(Object.keys(result.cartoes).sort()).toEqual(["pod", "va"]);
    // POD's current R$ 26,81 stays outside both cash and the card bucket.
    expect(result.totalCents).not.toBe(391_549 + 400_000 + 2_681);
  });

  it("total 31/12 = R$ 7.915,49 (dinheiro 3.915,49 + cartões 4.000)", () => {
    expect(result.totalCents).toBe(791_549);
    expect(result.totalCents).toBe(result.dinheiroFinalCents + 400_000);
  });

  it("linhas diárias vão de 19/12 a 31/12 e fecham em R$ 3.915,49", () => {
    expect(result.linhas).toHaveLength(13);
    expect(result.linhas[0]?.date).toBe("2026-12-19");
    expect(result.linhas.at(-1)?.date).toBe("2026-12-31");
    expect(result.linhas.at(-1)?.saldoCents).toBe(391_549);

    const day19 = result.linhas[0];
    expect(day19?.saidasCents).toBe(20_000);
    expect(day19?.saldoCents).toBe(189_256 - 20_000);
    expect(day19?.itens.map((item) => item.id)).toEqual(["comida-porco"]);

    const day31 = result.linhas.at(-1);
    expect(day31?.entradasCents).toBe(242_293);
    expect(day31?.saidasCents).toBe(20_000);
    expect(day31?.itens.map((item) => [item.kind, item.id])).toEqual([
      ["bill", "comida-gado"],
      ["salary", "salary"],
    ]);
  });

  it("does not count reconciled galinhas, overdue advogado-1600 or scenario-only comida-base in the base", () => {
    const counted = result.linhas.flatMap((line) => line.itens.map((item) => item.id));
    expect(counted).toEqual(["comida-porco", "comida-gado", "salary"]);
    expect(counted).not.toContain("galinhas-jean");
    expect(counted).not.toContain("advogado-1600");
    expect(counted).not.toContain("comida-base");
  });

  it("cenário arroz −60 → total R$ 7.855,49", () => {
    const arroz60 = result.cenarios.find((scenario) => scenario.id === "arroz-60");
    expect(arroz60).toMatchObject({
      dinheiroFinalCents: 385_549,
      cartoes: { va: 200_000, pod: 200_000 },
      totalCents: 785_549,
      deltaCents: -6_000,
    });
  });

  it("cenário arroz −100 → total R$ 7.815,49", () => {
    const arroz100 = result.cenarios.find((scenario) => scenario.id === "arroz-100");
    expect(arroz100).toMatchObject({
      dinheiroFinalCents: 381_549,
      totalCents: 781_549,
      deltaCents: -10_000,
    });
  });

  it("cenário advogado (fora do golden) desconta 1.600 do dinheiro", () => {
    const advogado = result.cenarios.find((scenario) => scenario.id === "advogado");
    expect(advogado).toMatchObject({
      dinheiroFinalCents: 231_549,
      totalCents: 631_549,
      deltaCents: -160_000,
    });
  });
});

describe("computeForecast — bill selection and rules", () => {
  const baseBill = (overrides: Partial<Bill>): Bill => ({
    id: "b",
    kind: "pagar",
    description: "bill",
    amountMinCents: 10_000,
    amountMaxCents: 10_000,
    precision: "exact",
    dueOn: null,
    status: "aberto",
    recurrence: "none",
    source: null,
    note: null,
    priority: 1,
    paidTransactionId: null,
    ...overrides,
  });

  it("counts open pagar bills due in window and priority-1 undated; ignores the rest", () => {
    const result = computeForecast({
      asOfDate: "2026-12-18",
      balance: {
        accounts: [{ id: "cash", kind: "cash", opening_cents: 100_000 }],
        transactions: [],
      },
      bills: [
        baseBill({ id: "in-window", dueOn: "2026-12-20", priority: 2 }),
        baseBill({ id: "undated-p1", dueOn: null, priority: 1 }),
        baseBill({ id: "undated-p3", dueOn: null, priority: 3 }),
        baseBill({ id: "overdue", dueOn: "2026-12-10" }),
        baseBill({ id: "due-today", dueOn: "2026-12-18" }),
        baseBill({ id: "next-year", dueOn: "2027-01-05" }),
        baseBill({ id: "paid", dueOn: "2026-12-20", status: "pago" }),
        baseBill({ id: "retido", dueOn: "2026-12-20", status: "retido" }),
        baseBill({ id: "receber", kind: "receber", dueOn: "2026-12-20" }),
      ],
    });

    const counted = result.linhas.flatMap((line) => line.itens.map((item) => item.id));
    expect(counted).toEqual(["in-window", "undated-p1"]);
    // 100.000 − 10.000 (20/12) − 10.000 (undated on 31/12) = 80.000.
    expect(result.dinheiroFinalCents).toBe(80_000);
    // Cards default to VA/POD 2.000 each and never touch cash.
    expect(result.dinheiroFinalCents).toBe(
      result.linhas.reduce(
        (sum, line) => sum + line.saldoCents - line.saldoAnteriorCents,
        0,
      ) + 100_000,
    );
  });

  it("uses amountMaxCents for range bills and puts undated bills on the horizon date", () => {
    const result = computeForecast({
      asOfDate: "2026-12-18",
      horizonDate: "2026-12-25",
      balance: {
        accounts: [{ id: "cash", kind: "cash", opening_cents: 50_000 }],
        transactions: [],
      },
      bills: [
        baseBill({
          id: "range",
          amountMinCents: 6_000,
          amountMaxCents: 10_000,
          precision: "range",
        }),
      ],
    });

    expect(result.linhas.at(-1)?.date).toBe("2026-12-25");
    expect(result.linhas.at(-1)?.saidasCents).toBe(10_000);
    expect(result.dinheiroFinalCents).toBe(40_000);
  });

  it("custom card loads override VA/POD but never add a VR bucket", () => {
    const result = computeForecast({
      asOfDate: "2026-12-18",
      balance: {
        accounts: [{ id: "cash", kind: "cash", opening_cents: 0 }],
        transactions: [],
      },
      bills: [],
      cardLoads: { vaCents: 100_000, podCents: 50_000, date: "2026-12-31" },
    });

    expect(result.cartoes).toEqual({ va: 100_000, pod: 50_000 });
    expect(result.dinheiroFinalCents).toBe(0);
    expect(result.totalCents).toBe(150_000);
  });

  it("applies scenarios on top of base with signed deltas and rejects unknown bills", () => {
    const result = computeForecast({
      asOfDate: "2026-12-18",
      balance: {
        accounts: [{ id: "cash", kind: "cash", opening_cents: 50_000 }],
        transactions: [],
      },
      bills: [baseBill({ id: "x", amountMaxCents: 20_000, amountMinCents: 20_000 })],
      scenarios: [
        { id: "with-x", label: "pagar x", addBills: [{ billId: "x" }] },
        { id: "with-extra", label: "extra", deltaCents: -5_000 },
      ],
    });

    // Base excludes x because a scenario references it.
    expect(result.dinheiroFinalCents).toBe(50_000);
    expect(result.cenarios.find((c) => c.id === "with-x")).toMatchObject({
      dinheiroFinalCents: 30_000,
      deltaCents: -20_000,
    });
    expect(result.cenarios.find((c) => c.id === "with-extra")).toMatchObject({
      dinheiroFinalCents: 45_000,
      deltaCents: -5_000,
    });

    expect(() =>
      computeForecast({
        asOfDate: "2026-12-18",
        balance: { accounts: [], transactions: [] },
        bills: [],
        scenarios: [{ id: "bad", label: "bad", addBills: [{ billId: "ghost" }] }],
      }),
    ).toThrow(/unknown bill "ghost"/);
  });
});

describe("computeForecast — validation (integer cents and ISO dates)", () => {
  const base = {
    asOfDate: "2026-12-18",
    balance: {
      accounts: [{ id: "cash", kind: "cash" as const, opening_cents: 1_000 }],
      transactions: [],
    },
    bills: [] as Bill[],
  };

  it("rejects float cents on salary and card loads", () => {
    expect(() =>
      computeForecast({
        ...base,
        salary: { date: "2026-12-31", netCents: 2_422.93 },
      }),
    ).toThrow(RangeError);
    expect(() => computeForecast({ ...base, cardLoads: { vaCents: 2_000.5 } })).toThrow(
      RangeError,
    );
  });

  it("rejects invalid dates and a horizon before asOf", () => {
    expect(() => computeForecast({ ...base, asOfDate: "18/12/2026" })).toThrow(
      RangeError,
    );
    expect(() => computeForecast({ ...base, asOfDate: "2026-02-30" })).toThrow(
      RangeError,
    );
    expect(() => computeForecast({ ...base, horizonDate: "2026-12-01" })).toThrow(
      /horizonDate .* is before asOfDate/,
    );
  });

  it("does not mutate its input", () => {
    const bills = fixtureBills();
    const snapshot = JSON.stringify(bills);
    computeForecast({
      asOfDate: "2026-12-18",
      balance: fixtureLedger(),
      bills,
      salary: { date: "2026-12-31", netCents: 242_293 },
      scenarios: SCENARIOS,
    });
    expect(JSON.stringify(bills)).toBe(snapshot);
  });
});
