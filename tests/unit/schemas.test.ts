import { describe, expect, it } from "vitest";
import {
  Account,
  Bill,
  BillStatus,
  Category,
  Direction,
  MoneyCents,
  PayrollInput,
  PositiveMoneyCents,
  TransactionInput,
  TransferInput,
} from "@/lib/domain/schemas";

const validBill = {
  id: "acordo-criminal",
  kind: "pagar" as const,
  description: "Acordo processo criminal",
  amountMinCents: 300000,
  amountMaxCents: 300000,
  precision: "exact" as const,
};

describe("MoneyCents", () => {
  it("accepts non-negative integer cents", () => {
    expect(MoneyCents.parse(0)).toBe(0);
    expect(MoneyCents.parse(1)).toBe(1);
    expect(MoneyCents.parse(242293)).toBe(242293);
  });

  it("rejects floats (12.34 / 1.5) and non-integers", () => {
    for (const bad of [12.34, 21.21, 2422.93, 1.5, 0.01]) {
      expect(MoneyCents.safeParse(bad).success).toBe(false);
    }
  });

  it("rejects negatives, NaN, Infinity and numeric strings", () => {
    for (const bad of [-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, "100", null]) {
      expect(MoneyCents.safeParse(bad).success).toBe(false);
    }
  });

  it("PositiveMoneyCents rejects zero, accepts 1", () => {
    expect(PositiveMoneyCents.safeParse(0).success).toBe(false);
    expect(PositiveMoneyCents.parse(1)).toBe(1);
  });
});

describe("Direction", () => {
  it("accepts only in/out", () => {
    expect(Direction.parse("in")).toBe("in");
    expect(Direction.parse("out")).toBe("out");
    for (const bad of ["both", "entrada", "IN", "in ", "", 1]) {
      expect(Direction.safeParse(bad).success).toBe(false);
    }
  });
});

describe("Bill", () => {
  it("applies defaults for status, recurrence, priority, dueOn and paidTransactionId", () => {
    const bill = Bill.parse(validBill);
    expect(bill.status).toBe("aberto");
    expect(bill.recurrence).toBe("none");
    expect(bill.priority).toBe(2);
    expect(bill.dueOn).toBeNull();
    expect(bill.paidTransactionId).toBeNull();
    expect(bill.source).toBeUndefined();
  });

  it("accepts the full bill shape", () => {
    const bill = Bill.parse({
      ...validBill,
      precision: "range",
      amountMaxCents: 350000,
      dueOn: "2027-01-15",
      status: "condicional",
      recurrence: "monthly",
      source: "informado pelo usuário",
      note: "PRIORIDADE MÁXIMA",
      priority: 1,
      paidTransactionId: "00000000-0000-4000-8000-000000000001",
    });
    expect(bill).toMatchObject({
      dueOn: "2027-01-15",
      status: "condicional",
      recurrence: "monthly",
      priority: 1,
    });
  });

  it("rejects float amounts", () => {
    expect(Bill.safeParse({ ...validBill, amountMinCents: 12.34 }).success).toBe(false);
    expect(
      Bill.safeParse({ ...validBill, amountMinCents: 300000, amountMaxCents: 300000.5 })
        .success,
    ).toBe(false);
  });

  it("rejects an invalid status", () => {
    for (const status of ["quitado", "aberto ", "ABERTO", "pago_parcial", "", "calote"]) {
      const result = Bill.safeParse({ ...validBill, status });
      expect(result.success).toBe(false);
    }
  });

  it("rejects priority outside 1..3 and non-integers", () => {
    for (const priority of [0, 4, 5, -1, 1.5, "1"]) {
      expect(Bill.safeParse({ ...validBill, priority }).success).toBe(false);
    }
    expect(Bill.parse({ ...validBill, priority: 3 }).priority).toBe(3);
  });

  it("rejects amountMaxCents < amountMinCents", () => {
    const result = Bill.safeParse({
      ...validBill,
      amountMinCents: 60000,
      amountMaxCents: 40000,
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid due dates and blank descriptions", () => {
    for (const dueOn of ["2026-02-30", "15/12/2026", "2026-13-01", "amanhã"]) {
      expect(Bill.safeParse({ ...validBill, dueOn }).success).toBe(false);
    }
    expect(Bill.safeParse({ ...validBill, description: "   " }).success).toBe(false);
    expect(Bill.safeParse({ ...validBill, id: "" }).success).toBe(false);
  });

  it("exposes exactly the seven bill statuses", () => {
    expect(BillStatus.options).toEqual([
      "aberto",
      "pago",
      "recebido",
      "condicional",
      "retido",
      "zerado",
      "a_renegociar",
    ]);
  });
});

describe("Account", () => {
  it("applies defaults and accepts a valid account", () => {
    const account = Account.parse({ id: "acc-1", name: "Caixa", kind: "cash" });
    expect(account).toMatchObject({
      usable: true,
      outsideBalance: false,
      openingCents: 0,
      isActive: true,
    });
  });

  it("rejects unknown kind and float openingCents", () => {
    expect(Account.safeParse({ id: "a", name: "x", kind: "credit" }).success).toBe(false);
    expect(
      Account.safeParse({ id: "a", name: "x", kind: "bank", openingCents: 10.5 }).success,
    ).toBe(false);
  });
});

describe("Category", () => {
  it("requires a valid direction", () => {
    expect(Category.parse({ id: "c1", name: "comida", direction: "out" }).isActive).toBe(
      true,
    );
    expect(
      Category.safeParse({ id: "c1", name: "comida", direction: "both" }).success,
    ).toBe(false);
  });
});

describe("TransactionInput", () => {
  const valid = {
    occurredOn: "2026-12-18",
    accountId: "acc-1",
    direction: "out" as const,
    amountCents: 11000,
    description: "Galinhas",
  };

  it("parses a minimal transaction with defaults", () => {
    const tx = TransactionInput.parse(valid);
    expect(tx.source).toBe("manual");
    expect(tx.isRefund).toBe(false);
  });

  it("rejects float, zero and negative amounts", () => {
    for (const amountCents of [12.34, 0, -100]) {
      expect(TransactionInput.safeParse({ ...valid, amountCents }).success).toBe(false);
    }
  });

  it("rejects invalid direction, blank description and bad date", () => {
    expect(TransactionInput.safeParse({ ...valid, direction: "both" }).success).toBe(
      false,
    );
    expect(TransactionInput.safeParse({ ...valid, description: "  " }).success).toBe(
      false,
    );
    expect(
      TransactionInput.safeParse({ ...valid, occurredOn: "18/12/2026" }).success,
    ).toBe(false);
  });

  it("rejects a transfer leg marked as refund", () => {
    const result = TransactionInput.safeParse({
      ...valid,
      isRefund: true,
      transferId: "tr-1",
    });
    expect(result.success).toBe(false);
  });

  it("accepts refund legs, paired or pending", () => {
    expect(
      TransactionInput.parse({
        ...valid,
        direction: "in",
        isRefund: true,
        refundOfId: "tx-1",
      }).isRefund,
    ).toBe(true);
    expect(
      TransactionInput.parse({ ...valid, direction: "in", isRefund: true }).isRefund,
    ).toBe(true);
  });
});

describe("TransferInput", () => {
  const valid = {
    occurredOn: "2026-12-18",
    fromAccountId: "acc-cdb",
    toAccountId: "acc-caixa",
    amountCents: 200000,
  };

  it("parses a transfer between two accounts", () => {
    const transfer = TransferInput.parse({ ...valid, kind: "cdb_redeem" });
    expect(transfer.kind).toBe("cdb_redeem");
    expect(TransferInput.parse(valid).kind).toBe("internal");
  });

  it("rejects the same account on both legs", () => {
    expect(
      TransferInput.safeParse({ ...valid, toAccountId: valid.fromAccountId }).success,
    ).toBe(false);
  });

  it("rejects float and zero amounts", () => {
    expect(TransferInput.safeParse({ ...valid, amountCents: 19.99 }).success).toBe(false);
    expect(TransferInput.safeParse({ ...valid, amountCents: 0 }).success).toBe(false);
  });
});

describe("PayrollInput", () => {
  it("applies defaults and accepts the December payslip numbers", () => {
    const payroll = PayrollInput.parse({
      grossCents: 950000,
      valeCents: 380000,
      healthCents: 94000,
      dentalCents: 2121,
      dependents: 2,
    });
    expect(payroll).toMatchObject({
      grossCents: 950000,
      valeCents: 380000,
      healthCents: 94000,
      dentalCents: 2121,
      otherDeductionsCents: 0,
      dependents: 2,
      useSimplifiedDeduction: false,
    });
  });

  it("rejects float cents, zero gross and out-of-range dependents", () => {
    expect(PayrollInput.safeParse({ grossCents: 9500.5 }).success).toBe(false);
    expect(PayrollInput.safeParse({ grossCents: 0 }).success).toBe(false);
    expect(
      PayrollInput.safeParse({ grossCents: 950000, valeCents: 3800.1 }).success,
    ).toBe(false);
    expect(PayrollInput.safeParse({ grossCents: 950000, dependents: 21 }).success).toBe(
      false,
    );
    expect(PayrollInput.safeParse({ grossCents: 950000, dependents: 1.5 }).success).toBe(
      false,
    );
  });
});
