import { describe, expect, it } from "vitest";
import { type BalanceAccount, computeBalance } from "@/lib/domain/balance";
import { computeRealized } from "@/lib/domain/realized";
import {
  createTransferPair,
  inferTransferKind,
  isTransferLeg,
  isValidTransferPair,
  patrimonyDeltaCents,
  signedLegCents,
  type TransferAccount,
  type TransferPair,
  withoutTransferLegs,
} from "@/lib/domain/transfers";

const ACCOUNTS: TransferAccount[] = [
  { id: "acc-caixa", kind: "cash", isActive: true },
  { id: "acc-c6", kind: "bank", isActive: true },
  { id: "acc-cdb", kind: "liquidity", isActive: true },
  { id: "acc-old", kind: "bank", isActive: false },
  { id: "acc-card", kind: "card", isActive: true },
];

interface LedgerTx {
  id?: string;
  accountId: string;
  direction: "in" | "out";
  amountCents: number;
  occurredOn: string;
  transferId: string | null;
  transfer_id?: string | null;
  isRefund: boolean;
  categoryId?: string | null;
}

const BASE_LEDGER: LedgerTx[] = [
  {
    id: "t1",
    accountId: "acc-caixa",
    direction: "in",
    amountCents: 1_024_700,
    occurredOn: "2026-12-15",
    transferId: null,
    isRefund: false,
    categoryId: "cat-salario",
  },
  {
    id: "t2",
    accountId: "acc-caixa",
    direction: "out",
    amountCents: 812_949,
    occurredOn: "2026-12-17",
    transferId: null,
    isRefund: false,
    categoryId: "cat-comida",
  },
  {
    id: "t3",
    accountId: "acc-c6",
    direction: "in",
    amountCents: 429_45,
    occurredOn: "2026-12-17",
    transferId: null,
    isRefund: true,
    categoryId: null,
  },
];

function realized(transactions: readonly LedgerTx[]) {
  const considered = withoutTransferLegs(transactions);
  const entriesCents = considered
    .filter((tx) => tx.direction === "in" && !tx.isRefund)
    .reduce((sum, tx) => sum + tx.amountCents, 0);
  const exitsCents = considered
    .filter((tx) => tx.direction === "out" && !tx.isRefund)
    .reduce((sum, tx) => sum + tx.amountCents, 0);
  return {
    entriesCents,
    exitsCents,
    surplusCents: entriesCents - exitsCents,
    consideredCount: considered.length,
  };
}

function patrimonyCents(transactions: readonly LedgerTx[]): number {
  return transactions.reduce(
    (total, tx) => total + (tx.direction === "in" ? tx.amountCents : -tx.amountCents),
    0,
  );
}

function balanceByAccount(transactions: readonly LedgerTx[]): Record<string, number> {
  const balances: Record<string, number> = {};
  for (const tx of transactions) {
    const signed = tx.direction === "in" ? tx.amountCents : -tx.amountCents;
    balances[tx.accountId] = (balances[tx.accountId] ?? 0) + signed;
  }
  return balances;
}

function ledgerWith(...pairs: TransferPair[]): LedgerTx[] {
  return [...BASE_LEDGER, ...pairs.flatMap((pair) => pair.legs)];
}

describe("createTransferPair — two-leg transfer domain", () => {
  it("builds a CDB apply pair (16/12, R$ 2.000, caixa → CDB)", () => {
    const pair = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-cdb",
        amountCents: 200_000,
        date: "2026-12-16",
        description: "Aplicação CDB liquidez diária",
        transferId: "transfer-apply-16",
      },
      ACCOUNTS,
    );

    expect(pair.transfer).toEqual({
      id: "transfer-apply-16",
      fromAccountId: "acc-caixa",
      toAccountId: "acc-cdb",
      amountCents: 200_000,
      occurredOn: "2026-12-16",
      kind: "cdb_apply",
      note: "Aplicação CDB liquidez diária",
    });
    expect(pair.legs).toHaveLength(2);
    expect(isValidTransferPair(pair.legs)).toBe(true);
  });

  it("builds a CDB redeem pair (18/12, R$ 2.000, CDB → caixa)", () => {
    const pair = createTransferPair(
      {
        fromAccountId: "acc-cdb",
        toAccountId: "acc-caixa",
        amountCents: 200_000,
        date: "2026-12-18",
        description: "Resgate CDB liquidez diária",
        transferId: "transfer-redeem-18",
      },
      ACCOUNTS,
    );

    expect(pair.transfer.kind).toBe("cdb_redeem");
    expect(pair.transfer.occurredOn).toBe("2026-12-18");
    expect(isValidTransferPair(pair.legs)).toBe(true);
  });

  it("builds a caixa ↔ C6 internal pair", () => {
    const pair = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-c6",
        amountCents: 50_000,
        date: "2026-12-18",
        description: "Caixa → C6",
      },
      ACCOUNTS,
    );

    expect(pair.transfer.kind).toBe("internal");
    expect(pair.transfer.id).toMatch(/.+/);
    expect(pair.transfer.note).toBe("Caixa → C6");
    expect(isValidTransferPair(pair.legs)).toBe(true);
  });

  it("returns two legs with identical amount, date, transferId and description", () => {
    const pair = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-cdb",
        amountCents: 200_000,
        date: "2026-12-16",
        description: "Aplicação CDB",
        transferId: "transfer-1",
      },
      ACCOUNTS,
    );

    const [outLeg, inLeg] = pair.legs;
    expect(outLeg.direction).toBe("out");
    expect(inLeg.direction).toBe("in");
    expect(outLeg.accountId).toBe("acc-caixa");
    expect(inLeg.accountId).toBe("acc-cdb");

    // The two legs are equal in everything except direction/account.
    for (const leg of pair.legs) {
      expect(leg.amountCents).toBe(200_000);
      expect(leg.occurredOn).toBe("2026-12-16");
      expect(leg.transferId).toBe("transfer-1");
      expect(leg.description).toBe("Aplicação CDB");
      expect(leg.isRefund).toBe(false);
      expect(leg.categoryId).toBeNull();
      expect(leg.source).toBe("system");
    }
    expect(outLeg).toMatchObject({
      transferId: inLeg.transferId,
      amountCents: inLeg.amountCents,
      occurredOn: inLeg.occurredOn,
      description: inLeg.description,
    });
    expect(outLeg.accountId).not.toBe(inLeg.accountId);
    expect(patrimonyDeltaCents(pair.legs)).toBe(0);
    expect(pair.legs.reduce((sum, leg) => sum + leg.amountCents, 0)).toBe(400_000);
  });

  it("leaves realized totals and patrimony unchanged across apply + redeem + caixa↔C6", () => {
    const apply = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-cdb",
        amountCents: 200_000,
        date: "2026-12-16",
        description: "Aplicação CDB",
        transferId: "transfer-apply-16",
      },
      ACCOUNTS,
    );
    const redeem = createTransferPair(
      {
        fromAccountId: "acc-cdb",
        toAccountId: "acc-caixa",
        amountCents: 200_000,
        date: "2026-12-18",
        description: "Resgate CDB",
        transferId: "transfer-redeem-18",
      },
      ACCOUNTS,
    );
    const internal = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-c6",
        amountCents: 50_000,
        date: "2026-12-18",
        description: "Caixa → C6",
        transferId: "transfer-internal-18",
      },
      ACCOUNTS,
    );

    const before = realized(BASE_LEDGER);
    const after = realized(ledgerWith(apply, redeem, internal));
    expect(after).toEqual(before);

    // Patrimony is conserved; the legs only redistribute balances.
    expect(patrimonyCents(ledgerWith(apply, redeem, internal))).toBe(
      patrimonyCents(BASE_LEDGER),
    );

    const balancesBefore = balanceByAccount(BASE_LEDGER);
    const balancesAfter = balanceByAccount(ledgerWith(apply, redeem, internal));
    // Apply + redeem round-trips R$ 2.000 back to caixa and CDB.
    expect(balancesAfter["acc-cdb"]).toBe(balancesBefore["acc-cdb"] ?? 0);
    // caixa → C6 moves R$ 500: caixa -500, C6 +500.
    expect(balancesAfter["acc-caixa"]).toBe((balancesBefore["acc-caixa"] ?? 0) - 50_000);
    expect(balancesAfter["acc-c6"]).toBe((balancesBefore["acc-c6"] ?? 0) + 50_000);
  });

  it("keeps the CDB round trip neutral even without the internal transfer", () => {
    const apply = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-cdb",
        amountCents: 200_000,
        date: "2026-12-16",
        transferId: "a",
      },
      ACCOUNTS,
    );
    const redeem = createTransferPair(
      {
        fromAccountId: "acc-cdb",
        toAccountId: "acc-caixa",
        amountCents: 200_000,
        date: "2026-12-18",
        transferId: "b",
      },
      ACCOUNTS,
    );

    expect(realized(ledgerWith(apply, redeem))).toEqual(realized(BASE_LEDGER));
    expect(patrimonyCents(ledgerWith(apply, redeem))).toBe(patrimonyCents(BASE_LEDGER));
    const balancesBefore = balanceByAccount(BASE_LEDGER);
    const balancesAfter = balanceByAccount(ledgerWith(apply, redeem));
    expect(balancesAfter["acc-caixa"] ?? 0).toBe(balancesBefore["acc-caixa"] ?? 0);
    expect(balancesAfter["acc-c6"] ?? 0).toBe(balancesBefore["acc-c6"] ?? 0);
    expect(balancesAfter["acc-cdb"] ?? 0).toBe(balancesBefore["acc-cdb"] ?? 0);
    expect(balancesAfter["acc-cdb"] ?? 0).toBe(0);
  });

  it("defaults the description and infers kind from accounts", () => {
    const pair = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-cdb",
        amountCents: 1_000,
        date: "2026-12-16",
      },
      ACCOUNTS,
    );
    expect(pair.transfer.kind).toBe("cdb_apply");
    expect(pair.legs[0].description).toBe("Transfer: cdb_apply");
    expect(pair.transfer.note).toBeNull();
    expect(inferTransferKind("cash", "bank")).toBe("internal");
    expect(inferTransferKind("liquidity", "cash")).toBe("cdb_redeem");
  });

  it("marks transfer legs so realized filtering drops them (camel and snake case)", () => {
    const pair = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-cdb",
        amountCents: 200_000,
        date: "2026-12-16",
      },
      ACCOUNTS,
    );
    expect(pair.legs.every((leg) => isTransferLeg(leg))).toBe(true);
    expect(isTransferLeg({ transfer_id: "x" })).toBe(true);
    expect(isTransferLeg({ transferId: "x" })).toBe(true);
    expect(isTransferLeg({ transferId: null, transfer_id: null })).toBe(false);
    expect(withoutTransferLegs(ledgerWith(pair))).toHaveLength(BASE_LEDGER.length);
    expect(signedLegCents(pair.legs[0])).toBe(-200_000);
    expect(signedLegCents(pair.legs[1])).toBe(200_000);
  });

  it("rejects non-positive, float and unsafe amounts", () => {
    const base = {
      fromAccountId: "acc-caixa",
      toAccountId: "acc-cdb",
      date: "2026-12-16",
    };
    expect(() => createTransferPair({ ...base, amountCents: 0 }, ACCOUNTS)).toThrow();
    expect(() => createTransferPair({ ...base, amountCents: -100 }, ACCOUNTS)).toThrow();
    expect(() => createTransferPair({ ...base, amountCents: 10.5 }, ACCOUNTS)).toThrow();
    expect(() => createTransferPair({ ...base, amountCents: 1e30 }, ACCOUNTS)).toThrow();
    expect(() =>
      createTransferPair({ ...base, amountCents: "200000" }, ACCOUNTS),
    ).toThrow();
  });

  it("rejects the same account on both sides", () => {
    expect(() =>
      createTransferPair(
        {
          fromAccountId: "acc-caixa",
          toAccountId: "acc-caixa",
          amountCents: 1_000,
          date: "2026-12-16",
        },
        ACCOUNTS,
      ),
    ).toThrow(/different accounts/);
  });

  it("rejects unknown or inactive accounts", () => {
    expect(() =>
      createTransferPair(
        {
          fromAccountId: "acc-caixa",
          toAccountId: "acc-ghost",
          amountCents: 1_000,
          date: "2026-12-16",
        },
        ACCOUNTS,
      ),
    ).toThrow(/does not exist/);
    expect(() =>
      createTransferPair(
        {
          fromAccountId: "acc-old",
          toAccountId: "acc-caixa",
          amountCents: 1_000,
          date: "2026-12-16",
        },
        ACCOUNTS,
      ),
    ).toThrow(/not active/);
  });

  it("rejects malformed or impossible dates", () => {
    const base = {
      fromAccountId: "acc-caixa",
      toAccountId: "acc-cdb",
      amountCents: 1_000,
    };
    expect(() => createTransferPair({ ...base, date: "16/12/2026" }, ACCOUNTS)).toThrow();
    expect(() => createTransferPair({ ...base, date: "2026-02-30" }, ACCOUNTS)).toThrow();
  });

  it("flags a tampered pair as invalid", () => {
    const pair = createTransferPair(
      {
        fromAccountId: "acc-caixa",
        toAccountId: "acc-cdb",
        amountCents: 200_000,
        date: "2026-12-16",
      },
      ACCOUNTS,
    );
    const [outLeg, inLeg] = pair.legs;
    expect(isValidTransferPair([outLeg, { ...inLeg, amountCents: 199_999 }])).toBe(false);
    expect(isValidTransferPair([outLeg])).toBe(false);
    expect(
      isValidTransferPair([outLeg, { ...inLeg, transferId: "another-transfer" }]),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Neutrality against the real realized + balance domains (not local copies).
// ---------------------------------------------------------------------------

interface IntegrationLedgerRow {
  id: string;
  accountId: string;
  account_id: string;
  direction: "in" | "out";
  amountCents: number;
  amount_cents: number;
  occurredOn: string;
  occurred_on: string;
  transferId: string | null;
  transfer_id: string | null;
  refundOfId: string | null;
  refund_of_id: string | null;
  isRefund: boolean;
  is_refund: boolean;
  categoryId: string | null;
  [key: string]: unknown;
}

const INTEGRATION_ACCOUNTS: BalanceAccount[] = [
  {
    id: "acc-caixa",
    name: "Caixa",
    kind: "cash",
    usable: true,
    outside_balance: false,
    opening_cents: 200_117,
  },
  {
    id: "acc-c6",
    name: "C6",
    kind: "bank",
    usable: true,
    outside_balance: false,
    opening_cents: 139,
  },
  {
    id: "acc-cdb",
    name: "CDB 100% CDI",
    kind: "liquidity",
    usable: true,
    outside_balance: false,
    opening_cents: 0,
  },
  {
    id: "acc-pod",
    name: "POD",
    kind: "card",
    usable: false,
    outside_balance: true,
    card_mask: "7059",
    opening_cents: 2_681,
  },
];

const INTEGRATION_BASE: IntegrationLedgerRow[] = [
  {
    id: "base-in-15",
    accountId: "acc-caixa",
    account_id: "acc-caixa",
    direction: "in",
    amountCents: 1_024_700,
    amount_cents: 1_024_700,
    occurredOn: "2026-12-15",
    occurred_on: "2026-12-15",
    transferId: null,
    transfer_id: null,
    refundOfId: null,
    refund_of_id: null,
    isRefund: false,
    is_refund: false,
    categoryId: "cat-salario",
  },
  {
    id: "base-out-17",
    accountId: "acc-caixa",
    account_id: "acc-caixa",
    direction: "out",
    amountCents: 812_949,
    amount_cents: 812_949,
    occurredOn: "2026-12-17",
    occurred_on: "2026-12-17",
    transferId: null,
    transfer_id: null,
    refundOfId: null,
    refund_of_id: null,
    isRefund: false,
    is_refund: false,
    categoryId: "cat-mercado",
  },
];

function asLegRows(pair: TransferPair): IntegrationLedgerRow[] {
  return pair.legs.map((leg, index) => ({
    id: `${leg.transferId}:${leg.direction}:${index}`,
    accountId: leg.accountId,
    account_id: leg.accountId,
    direction: leg.direction,
    amountCents: leg.amountCents,
    amount_cents: leg.amountCents,
    occurredOn: leg.occurredOn,
    occurred_on: leg.occurredOn,
    transferId: leg.transferId,
    transfer_id: leg.transferId,
    refundOfId: null,
    refund_of_id: null,
    isRefund: leg.isRefund,
    is_refund: leg.isRefund,
    categoryId: leg.categoryId,
  }));
}

describe("transfer neutrality in realized + balance domains", () => {
  const apply = createTransferPair(
    {
      fromAccountId: "acc-caixa",
      toAccountId: "acc-cdb",
      amountCents: 200_000,
      date: "2026-12-16",
      description: "Aplicação CDB 16/12",
      transferId: "transfer-apply-16",
    },
    ACCOUNTS,
  );
  const redeem = createTransferPair(
    {
      fromAccountId: "acc-cdb",
      toAccountId: "acc-caixa",
      amountCents: 200_000,
      date: "2026-12-18",
      description: "Resgate CDB 18/12",
      transferId: "transfer-redeem-18",
    },
    ACCOUNTS,
  );
  const internal = createTransferPair(
    {
      fromAccountId: "acc-caixa",
      toAccountId: "acc-c6",
      amountCents: 50_000,
      date: "2026-12-18",
      description: "Caixa → C6",
      transferId: "transfer-internal-18",
    },
    ACCOUNTS,
  );

  const transferRows = [
    ...asLegRows(apply),
    ...asLegRows(redeem),
    ...asLegRows(internal),
  ];

  it("createTransferPair produces legs the real computeRealized ignores entirely", () => {
    const base = computeRealized({
      transactions: INTEGRATION_BASE,
      from: "2026-11-30",
      to: "2026-12-18",
    });
    const withTransfers = computeRealized({
      transactions: [...INTEGRATION_BASE, ...transferRows],
      from: "2026-11-30",
      to: "2026-12-18",
    });

    expect(withTransfers.entriesCents).toBe(base.entriesCents);
    expect(withTransfers.exitsCents).toBe(base.exitsCents);
    expect(withTransfers.netCents).toBe(base.netCents);
    expect(withTransfers.consideredCount).toBe(base.consideredCount);
    expect(withTransfers.consideredIds).toEqual(base.consideredIds);
    expect(withTransfers.excluded.transferLegsCount).toBe(6);
    // R$ 2.000 apply + R$ 2.000 redeem + R$ 500 internal = R$ 4.500 across 6 legs.
    expect(base.grossCount).toBe(2);
    expect(withTransfers.grossCount).toBe(8);
  });

  it("the real computeBalance keeps available patrimony unchanged at 18/12", () => {
    const before = computeBalance({
      accounts: INTEGRATION_ACCOUNTS,
      transactions: INTEGRATION_BASE,
      asOf: "2026-12-18",
    });
    const after = computeBalance({
      accounts: INTEGRATION_ACCOUNTS,
      transactions: [...INTEGRATION_BASE, ...transferRows],
      asOf: "2026-12-18",
    });

    expect(after.availableCents).toBe(before.availableCents);
    // Apply 16/12 → redeem 18/12 round-trips R$ 2.000 (CDB back to zero).
    // Caixa → C6 R$ 500 only redistributes between counted accounts.
    const balances = Object.fromEntries(
      after.components.map((component) => [component.accountId, component.balanceCents]),
    );
    const beforeBalances = Object.fromEntries(
      before.components.map((component) => [component.accountId, component.balanceCents]),
    );
    expect(balances["acc-cdb"]).toBe(beforeBalances["acc-cdb"]);
    expect(balances["acc-cdb"]).toBe(0);
    expect(balances["acc-caixa"]).toBe((beforeBalances["acc-caixa"] ?? 0) - 50_000);
    expect(balances["acc-c6"]).toBe((beforeBalances["acc-c6"] ?? 0) + 50_000);
    // POD card never enters available even with the transfer legs around.
    expect(after.cards.map((card) => card.accountId)).toEqual(["acc-pod"]);
    expect(after.cards[0]?.countedInAvailable).toBe(false);
  });

  it("an apply on 16/12 alone already leaves available unchanged (CDB is liquidity)", () => {
    const before = computeBalance({
      accounts: INTEGRATION_ACCOUNTS,
      transactions: INTEGRATION_BASE,
      asOf: "2026-12-16",
    });
    const after = computeBalance({
      accounts: INTEGRATION_ACCOUNTS,
      transactions: [...INTEGRATION_BASE, ...asLegRows(apply)],
      asOf: "2026-12-16",
    });

    expect(after.availableCents).toBe(before.availableCents);
    const balances = Object.fromEntries(
      after.components.map((component) => [component.accountId, component.balanceCents]),
    );
    expect(balances["acc-caixa"]).toBe(
      (before.components.find((component) => component.accountId === "acc-caixa")
        ?.balanceCents ?? 0) - 200_000,
    );
    expect(balances["acc-cdb"]).toBe(200_000);
  });
});
