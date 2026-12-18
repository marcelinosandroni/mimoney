import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type BalanceAccount,
  type BalanceTransaction,
  computeBalance,
} from "@/lib/domain/balance";

const FIXTURE = resolve(
  fileURLToPath(new URL("../fixtures/financeiro/saldos.json", import.meta.url)),
);

interface SaldosFixture {
  data_base: string;
  caixa: number;
  c6: number;
  cartoes: Record<string, number>;
  nao_usaveis: Record<string, { valor: number; motivo: string }>;
  liquidez_diaria: { valor: number };
  observacao: string;
}

const saldos = JSON.parse(readFileSync(FIXTURE, "utf8")) as SaldosFixture;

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

describe("computeBalance — saldos.json fixture", () => {
  it("18/12 available = R$ 1.892,56 (caixa 1.891,17 + C6 1,39), POD 26,81 outside", () => {
    const { accounts, transactions } = fixtureLedger();
    const result = computeBalance({ accounts, transactions, asOf: "2026-12-18" });

    expect(result.availableCents).toBe(189256);
    expect(result.components.map((c) => [c.accountId, c.balanceCents])).toEqual([
      ["caixa", 189117],
      ["c6", 139],
      ["cdb", 0],
    ]);

    const pod = result.cards.find((c) => c.accountId === "pod-7059");
    expect(pod).toMatchObject({
      name: "POD",
      balanceCents: 2681,
      usable: false,
      outsideBalance: true,
      countedInAvailable: false,
    });
    expect(result.availableCents).toBe(189117 + 139);
    expect(result.availableCents).not.toBe(189256 + 2681);
  });

  it("keeps the 17/12 data_base snapshot before the 18/12 payment", () => {
    const { accounts, transactions } = fixtureLedger();
    const result = computeBalance({ accounts, transactions, asOf: "2026-12-17" });

    expect(result.availableCents).toBe(200256);
    expect(result.components.map((c) => c.balanceCents)).toEqual([200117, 139, 0]);
  });

  it("reports every card separately and never adds a card to available", () => {
    const { accounts, transactions } = fixtureLedger();
    const result = computeBalance({ accounts, transactions, asOf: "2026-12-18" });

    expect(result.cards.map((c) => c.accountId)).toEqual(["va-5011", "pod-7059"]);
    expect(result.cards.every((c) => c.countedInAvailable === false)).toBe(true);
    expect(result.cards.find((c) => c.accountId === "va-5011")?.usable).toBe(true);
  });
});

describe("computeBalance — inclusion and exclusion rules", () => {
  it("sums cash + bank + liquidity and excludes cards even when fully usable", () => {
    const result = computeBalance({
      accounts: [
        { id: "cash", kind: "cash", opening_cents: 10000 },
        { id: "bank", kind: "bank", opening_cents: 20000 },
        { id: "liq", kind: "liquidity", opening_cents: 30000 },
        { id: "card", kind: "card", usable: true, opening_cents: 99999 },
      ],
      transactions: [],
      asOf: "2026-12-18",
    });

    expect(result.availableCents).toBe(60000);
    expect(result.components.map((c) => c.accountId)).toEqual(["cash", "bank", "liq"]);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]?.balanceCents).toBe(99999);
  });

  it("excludes usable=false and outside_balance=true non-card accounts into outside", () => {
    const result = computeBalance({
      accounts: [
        { id: "cash", kind: "cash", opening_cents: 10000 },
        { id: "frozen", kind: "bank", usable: false, opening_cents: 5000 },
        { id: "kept-out", kind: "liquidity", outside_balance: true, opening_cents: 7000 },
        {
          id: "both",
          kind: "bank",
          usable: false,
          outside_balance: true,
          opening_cents: 300,
        },
      ],
      transactions: [],
      asOf: "2026-12-18",
    });

    expect(result.availableCents).toBe(10000);
    expect(result.components.map((c) => c.accountId)).toEqual(["cash"]);
    expect(result.outside.map((o) => [o.accountId, o.reason, o.balanceCents])).toEqual([
      ["frozen", "not_usable", 5000],
      ["kept-out", "outside_balance", 7000],
      ["both", "outside_balance", 300],
    ]);
    expect(result.outside.every((o) => o.countedInAvailable === false)).toBe(true);
  });

  it("defaults usable=true, outside_balance=false and opening_cents=0", () => {
    const result = computeBalance({
      accounts: [{ id: "cash", kind: "cash" }],
      transactions: [],
      asOf: "2026-12-18",
    });
    expect(result.availableCents).toBe(0);
    expect(result.components[0]?.balanceCents).toBe(0);
    expect(result.outside).toEqual([]);
  });

  it("ignores transactions after asOf and on unknown accounts", () => {
    const result = computeBalance({
      accounts: [{ id: "cash", kind: "cash", opening_cents: 1000 }],
      transactions: [
        {
          account_id: "cash",
          direction: "in",
          amount_cents: 500,
          occurred_on: "2026-12-18",
        },
        {
          account_id: "cash",
          direction: "in",
          amount_cents: 900,
          occurred_on: "2026-12-19",
        },
        {
          account_id: "ghost",
          direction: "out",
          amount_cents: 700,
          occurred_on: "2026-12-18",
        },
      ],
      asOf: "2026-12-18",
    });
    expect(result.availableCents).toBe(1500);
  });
});

describe("computeBalance — transfers and refunds for balance", () => {
  it("counts both transfer legs as real account movements (neutro only for realized)", () => {
    const result = computeBalance({
      accounts: [
        { id: "cash", kind: "cash", opening_cents: 100000 },
        { id: "cdb", kind: "liquidity", opening_cents: 0 },
      ],
      transactions: [
        {
          account_id: "cash",
          direction: "out",
          amount_cents: 20000,
          occurred_on: "2026-12-16",
          transfer_id: "tr-1",
        },
        {
          account_id: "cdb",
          direction: "in",
          amount_cents: 20000,
          occurred_on: "2026-12-16",
          transfer_id: "tr-1",
        },
      ],
      asOf: "2026-12-18",
    });

    expect(result.components.map((c) => [c.accountId, c.balanceCents])).toEqual([
      ["cash", 80000],
      ["cdb", 20000],
    ]);
    expect(result.availableCents).toBe(100000);
  });

  it("lets a CDB redeem move money back into cash with available unchanged", () => {
    const result = computeBalance({
      accounts: [
        { id: "cash", kind: "cash", opening_cents: 1000 },
        { id: "cdb", kind: "liquidity", opening_cents: 200000 },
      ],
      transactions: [
        {
          account_id: "cdb",
          direction: "out",
          amount_cents: 200000,
          occurred_on: "2026-12-18",
          transfer_id: "tr-2",
        },
        {
          account_id: "cash",
          direction: "in",
          amount_cents: 200000,
          occurred_on: "2026-12-18",
          transfer_id: "tr-2",
        },
      ],
      asOf: "2026-12-18",
    });

    expect(result.components.map((c) => c.balanceCents)).toEqual([201000, 0]);
    expect(result.availableCents).toBe(201000);
  });

  it("counts a refund back into cash and nets a fully refunded purchase to zero", () => {
    const result = computeBalance({
      accounts: [{ id: "cash", kind: "cash", opening_cents: 50000 }],
      transactions: [
        {
          account_id: "cash",
          direction: "out",
          amount_cents: 1110,
          occurred_on: "2026-12-10",
        },
        {
          account_id: "cash",
          direction: "in",
          amount_cents: 1110,
          occurred_on: "2026-12-12",
          is_refund: true,
          refund_of_id: "purchase-1",
        },
      ],
      asOf: "2026-12-18",
    });
    expect(result.availableCents).toBe(50000);
    expect(result.components[0]?.transactionsCents).toBe(0);
  });

  it("keeps a pending refund visible: refund not yet received leaves cash lower", () => {
    const result = computeBalance({
      accounts: [{ id: "cash", kind: "cash", opening_cents: 50000 }],
      transactions: [
        {
          account_id: "cash",
          direction: "out",
          amount_cents: 10000,
          occurred_on: "2026-12-10",
        },
      ],
      asOf: "2026-12-18",
    });
    expect(result.availableCents).toBe(40000);

    const afterRefund = computeBalance({
      accounts: [{ id: "cash", kind: "cash", opening_cents: 50000 }],
      transactions: [
        {
          account_id: "cash",
          direction: "out",
          amount_cents: 10000,
          occurred_on: "2026-12-10",
        },
        {
          account_id: "cash",
          direction: "in",
          amount_cents: 10000,
          occurred_on: "2026-12-18",
          is_refund: true,
        },
      ],
      asOf: "2026-12-18",
    });
    expect(afterRefund.availableCents).toBe(50000);
  });
});

describe("computeBalance — input validation (integer cents only)", () => {
  const baseAccounts: BalanceAccount[] = [
    { id: "cash", kind: "cash", opening_cents: 1000 },
  ];

  it("rejects float amounts and non-integer opening balances", () => {
    expect(() =>
      computeBalance({
        accounts: baseAccounts,
        transactions: [
          {
            account_id: "cash",
            direction: "in",
            amount_cents: 10.5,
            occurred_on: "2026-12-18",
          },
        ],
        asOf: "2026-12-18",
      }),
    ).toThrow(RangeError);

    expect(() =>
      computeBalance({
        accounts: [{ id: "cash", kind: "cash", opening_cents: 10.01 }],
        transactions: [],
        asOf: "2026-12-18",
      }),
    ).toThrow(RangeError);
  });

  it("rejects invalid ISO dates", () => {
    expect(() =>
      computeBalance({ accounts: baseAccounts, transactions: [], asOf: "18/12/2026" }),
    ).toThrow(RangeError);

    expect(() =>
      computeBalance({ accounts: baseAccounts, transactions: [], asOf: "2026-02-30" }),
    ).toThrow(RangeError);

    expect(() =>
      computeBalance({
        accounts: baseAccounts,
        transactions: [
          {
            account_id: "cash",
            direction: "in",
            amount_cents: 100,
            occurred_on: "2026-13-01",
          },
        ],
        asOf: "2026-12-18",
      }),
    ).toThrow(RangeError);
  });

  it("rejects duplicate account ids and unknown kinds", () => {
    expect(() =>
      computeBalance({
        accounts: [
          { id: "cash", kind: "cash" },
          { id: "cash", kind: "bank" },
        ],
        transactions: [],
        asOf: "2026-12-18",
      }),
    ).toThrow(/duplicate account id/);

    expect(() =>
      computeBalance({
        accounts: [{ id: "x", kind: "crypto" as BalanceAccount["kind"] }],
        transactions: [],
        asOf: "2026-12-18",
      }),
    ).toThrow(/unknown kind/);
  });

  it("rejects unsafe integers", () => {
    expect(() =>
      computeBalance({
        accounts: [{ id: "cash", kind: "cash", opening_cents: Number.MAX_SAFE_INTEGER }],
        transactions: [
          {
            account_id: "cash",
            direction: "in",
            amount_cents: 1,
            occurred_on: "2026-12-18",
          },
        ],
        asOf: "2026-12-18",
      }),
    ).toThrow(RangeError);
  });
});
