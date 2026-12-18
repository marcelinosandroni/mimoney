import { describe, expect, it } from "vitest";
import {
  buildDashboardSnapshot,
  type DashboardInput,
  type DashboardTransactionRow,
} from "@/features/dashboard/snapshot";

const FROM = "2026-12-01";
const TO = "2026-12-03";

function tx(
  overrides: Partial<DashboardTransactionRow> & { id: string },
): DashboardTransactionRow {
  return {
    occurred_on: "2026-12-01",
    account_id: "conta",
    direction: "out",
    amount_cents: 0,
    category_id: null,
    description: overrides.id,
    is_refund: false,
    refund_of_id: null,
    transfer_id: null,
    ...overrides,
  };
}

function input(overrides: Partial<DashboardInput> = {}): DashboardInput {
  return {
    accounts: [
      {
        id: "conta",
        name: "Caixa",
        kind: "cash",
        usable: true,
        outside_balance: false,
        opening_cents: 0,
      },
      {
        id: "banco",
        name: "Banco",
        kind: "bank",
        usable: true,
        outside_balance: false,
        opening_cents: 0,
      },
    ],
    categories: [
      { id: "salario", name: "Salário", direction: "in" },
      { id: "comida", name: "Comida", direction: "out" },
      { id: "transporte", name: "Transporte", direction: "out" },
    ],
    transactions: [
      // in: counts as entry
      tx({
        id: "salario-1",
        direction: "in",
        amount_cents: 10_000,
        category_id: "salario",
      }),
      // out: counts as exit
      tx({ id: "mercado", amount_cents: 4_000, category_id: "comida" }),
      // out with a partial refund: nets to 1_000
      tx({
        id: "lanche",
        occurred_on: "2026-12-02",
        amount_cents: 1_500,
        category_id: "comida",
      }),
      tx({
        id: "estorno-lanche",
        occurred_on: "2026-12-02",
        direction: "in",
        amount_cents: 500,
        is_refund: true,
        refund_of_id: "lanche",
      }),
      // out fully refunded: annulled, excluded from realized and categories
      tx({
        id: "ônibus",
        occurred_on: "2026-12-03",
        amount_cents: 5_000,
        category_id: "transporte",
      }),
      tx({
        id: "estorno-ônibus",
        occurred_on: "2026-12-03",
        direction: "in",
        amount_cents: 5_000,
        is_refund: true,
        refund_of_id: "ônibus",
      }),
      // internal transfer: neutral in realized AND in available (two legs)
      tx({ id: "transf-out", amount_cents: 2_000, transfer_id: "tr-1" }),
      tx({
        id: "transf-in",
        account_id: "banco",
        direction: "in",
        amount_cents: 2_000,
        transfer_id: "tr-1",
      }),
    ],
    bills: [
      {
        id: "vencida",
        kind: "pagar",
        description: "Advogado",
        amount_min_cents: 160_000,
        amount_max_cents: 160_000,
        precision: "exact",
        due_on: "2026-12-02",
        status: "aberto",
        recurrence: "none",
        source: null,
        note: null,
        priority: 1,
        paid_transaction_id: null,
      },
      {
        id: "hoje",
        kind: "pagar",
        description: "Comida",
        amount_min_cents: 6_000,
        amount_max_cents: 10_000,
        precision: "range",
        due_on: "2026-12-03",
        status: "aberto",
        recurrence: "none",
        source: null,
        note: null,
        priority: 2,
        paid_transaction_id: null,
      },
      {
        id: "proxima",
        kind: "receber",
        description: "Carro",
        amount_min_cents: 20_000,
        amount_max_cents: 20_000,
        precision: "exact",
        due_on: "2026-12-05",
        status: "aberto",
        recurrence: "none",
        source: null,
        note: null,
        priority: 3,
        paid_transaction_id: null,
      },
      {
        id: "paga",
        kind: "pagar",
        description: "Já paga",
        amount_min_cents: 1_000,
        amount_max_cents: 1_000,
        precision: "exact",
        due_on: "2026-12-01",
        status: "pago",
        recurrence: "none",
        source: null,
        note: null,
        priority: 1,
        paid_transaction_id: "salario-1",
      },
    ],
    from: FROM,
    to: TO,
    ...overrides,
  };
}

describe("buildDashboardSnapshot", () => {
  it("takes KPIs from the domain and keeps transfer/refund rules intact", () => {
    const snapshot = buildDashboardSnapshot(input());

    expect(snapshot.kpis.entriesCents).toBe(10_000);
    expect(snapshot.kpis.exitsCents).toBe(5_000);
    expect(snapshot.kpis.netCents).toBe(5_000);
    expect(snapshot.kpis.consideredCount).toBe(3);
    // 10_000 - 4_000 - 1_500 + 500 - 5_000 + 5_000 + transfer net 0
    expect(snapshot.kpis.availableCents).toBe(5_000);
  });

  it("groups the realized flows into one point per calendar day", () => {
    const snapshot = buildDashboardSnapshot(input());

    expect(snapshot.daily).toEqual([
      { date: "2026-12-01", entriesCents: 10_000, exitsCents: 4_000 },
      { date: "2026-12-02", entriesCents: 0, exitsCents: 1_000 },
      { date: "2026-12-03", entriesCents: 0, exitsCents: 0 },
    ]);
  });

  it("ranks categories by netted exits and drops fully refunded ones", () => {
    const snapshot = buildDashboardSnapshot(input());

    expect(snapshot.categories).toEqual([
      { key: "comida", name: "Comida", exitsCents: 5_000, share: 1 },
    ]);
  });

  it("lists open bills sorted by due date with urgency against the period end", () => {
    const snapshot = buildDashboardSnapshot(input());

    expect(snapshot.bills.map((bill) => [bill.id, bill.urgency, bill.daysUntil])).toEqual(
      [
        ["vencida", "vencida", -1],
        ["hoje", "hoje", 0],
        ["proxima", "proxima", 2],
      ],
    );
  });

  it("uses the golden dashboard period and available components by default", () => {
    const snapshot = buildDashboardSnapshot(input({ from: undefined, to: undefined }));
    expect(snapshot.period).toEqual({ from: "2026-11-30", to: "2026-12-18" });
  });
});
