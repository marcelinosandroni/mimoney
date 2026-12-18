import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  addOneMonthClamped,
  billBaseId,
  billCompetenceMonth,
  billNeedsAmount,
  billPaymentExternalHash,
  canPayBill,
  directionForKind,
  nextOccurrenceBill,
  paidStatusForKind,
  parsePayAmountInput,
  parsePayBillForm,
  parsePayFlash,
  resolveBillPayment,
  todayIsoDate,
} from "@/app/contas/_lib/pay";
import { parseContasCsv } from "@/lib/domain/bills";
import { Bill } from "@/lib/domain/schemas";

const FIXTURES = resolve(
  fileURLToPath(new URL("../fixtures/financeiro/", import.meta.url)),
);
const bills = parseContasCsv(readFileSync(resolve(FIXTURES, "contas.csv"), "utf8"));

const ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CATEGORY_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function fixtureBill(id: string): Bill {
  const found = bills.find((bill) => bill.id === id);
  if (!found) throw new Error(`missing fixture bill ${id}`);
  return found;
}

function formData(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function openBill(overrides: Partial<Bill> = {}): Bill {
  return Bill.parse({
    id: "energia",
    kind: "pagar",
    description: "Energia elétrica",
    amountMinCents: 40_000,
    amountMaxCents: 60_000,
    precision: "range",
    dueOn: "2026-12-05",
    status: "aberto",
    recurrence: "none",
    source: null,
    note: null,
    priority: 2,
    paidTransactionId: null,
    ...overrides,
  });
}

describe("external_hash determinístico (TASK-6.2)", () => {
  it("uses bill:<bill_id>:<YYYY-MM> from due_on (or payment date when no due)", () => {
    expect(billPaymentExternalHash("salario-31", "2026-12")).toBe(
      "bill:salario-31:2026-12",
    );
    expect(billCompetenceMonth({ dueOn: "2027-01-15" }, "2026-12-18")).toBe("2027-01");
    expect(billCompetenceMonth({ dueOn: null }, "2026-12-18")).toBe("2026-12");
  });

  it("same bill + competence always yields the same hash (double click)", () => {
    const bill = fixtureBill("salario-31");
    const input = { accountId: ACCOUNT_ID, occurredOn: "2026-12-31" };
    const first = resolveBillPayment(bill, input);
    const second = resolveBillPayment(bill, input);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.transaction.externalHash).toBe("bill:salario-31:2026-12");
      expect(second.transaction.externalHash).toBe(first.transaction.externalHash);
    }
  });
});

describe("resolveBillPayment (TASK-6.2)", () => {
  it("pagar → saída (out), status pago, exact min=max uses amount without typing", () => {
    const bill = fixtureBill("acordo-criminal");
    expect(bill.precision).toBe("exact");
    expect(bill.amountMinCents).toBe(bill.amountMaxCents);
    expect(billNeedsAmount(bill)).toBe(false);

    const result = resolveBillPayment(bill, {
      accountId: ACCOUNT_ID,
      occurredOn: "2027-01-15",
      amountCents: null,
      categoryId: CATEGORY_ID,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.billStatus).toBe("pago");
    expect(result.transaction.direction).toBe("out");
    expect(result.transaction.amountCents).toBe(300_000);
    expect(result.transaction.accountId).toBe(ACCOUNT_ID);
    expect(result.transaction.categoryId).toBe(CATEGORY_ID);
    expect(result.transaction.occurredOn).toBe("2027-01-15");
    expect(result.transaction.detail).toBe("acordo-criminal");
    expect(result.transaction.externalHash).toBe("bill:acordo-criminal:2027-01");
    // acordo-criminal is monthly with due 2027-01-15 → next occurrence 2027-02-15.
    expect(result.nextBill?.id).toBe("acordo-criminal-2027-02");
    expect(result.nextBill?.dueOn).toBe("2027-02-15");
  });

  it("receber → entrada (in), status recebido", () => {
    const bill = fixtureBill("salario-31");
    const result = resolveBillPayment(bill, {
      accountId: ACCOUNT_ID,
      occurredOn: "2026-12-31",
      amountCents: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.transaction.direction).toBe("in");
    expect(result.billStatus).toBe("recebido");
    expect(result.transaction.amountCents).toBe(242_293);
    expect(result.transaction.externalHash).toBe("bill:salario-31:2026-12");
    expect(result.nextBill?.id).toBe("salario-31-2027-01");
    expect(result.nextBill?.dueOn).toBe("2027-01-31");
    expect(directionForKind("receber")).toBe("in");
    expect(paidStatusForKind("receber")).toBe("recebido");
  });

  it("range/estimate bill demands a typed amount", () => {
    const bill = openBill();
    expect(billNeedsAmount(bill)).toBe(true);

    const missing = resolveBillPayment(bill, {
      accountId: ACCOUNT_ID,
      occurredOn: "2026-12-05",
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.fieldErrors?.amount).toMatch(/valor/i);
    }

    const given = resolveBillPayment(bill, {
      accountId: ACCOUNT_ID,
      occurredOn: "2026-12-05",
      amountCents: 51_234,
    });
    expect(given.ok).toBe(true);
    if (given.ok) expect(given.transaction.amountCents).toBe(51_234);

    // fixture estimado bill (aberto, monthly) also needs a typed value
    const estimate = fixtureBill("dividas-negociacao");
    expect(estimate.precision).toBe("estimate");
    const rejected = resolveBillPayment(estimate, {
      accountId: ACCOUNT_ID,
      occurredOn: "2027-01-15",
    });
    expect(rejected.ok).toBe(false);
  });

  it("refuses a bill that already has paid_transaction_id (never creates a 2nd tx)", () => {
    const bill = openBill({
      paidTransactionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      status: "pago",
    });
    const result = resolveBillPayment(bill, {
      accountId: ACCOUNT_ID,
      occurredOn: "2026-12-18",
      amountCents: 50_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/já foi paga/i);
    expect(canPayBill(bill)).toBe(false);
  });

  it("refuses bills that are not aberto (retido/condicional/calote/zerado)", () => {
    for (const status of ["retido", "condicional", "a_renegociar", "zerado"] as const) {
      const bill = openBill({
        status,
        amountMinCents: 1_000,
        amountMaxCents: 1_000,
        precision: "exact",
      });
      const result = resolveBillPayment(bill, {
        accountId: ACCOUNT_ID,
        occurredOn: "2026-12-18",
      });
      expect(result.ok).toBe(false);
    }
  });

  it("rejects invalid payment dates", () => {
    const bill = fixtureBill("salario-31");
    const result = resolveBillPayment(bill, {
      accountId: ACCOUNT_ID,
      occurredOn: "2026-02-31",
    });
    expect(result.ok).toBe(false);
  });

  it("bill without recurrence or due date has no next occurrence", () => {
    const oneOff = openBill({
      amountMinCents: 1_000,
      amountMaxCents: 1_000,
      precision: "exact",
      recurrence: "none",
    });
    const result = resolveBillPayment(oneOff, {
      accountId: ACCOUNT_ID,
      occurredOn: "2026-12-18",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.nextBill).toBeNull();

    const noDue = openBill({
      amountMinCents: 1_000,
      amountMaxCents: 1_000,
      precision: "exact",
      recurrence: "monthly",
      dueOn: null,
    });
    expect(nextOccurrenceBill(noDue)).toBeNull();
  });
});

describe("recorrência mensal: próximo vencimento (TASK-6.2)", () => {
  it("adds one calendar month, clamping end-of-month days and leap years", () => {
    expect(addOneMonthClamped("2026-12-15")).toBe("2027-01-15");
    expect(addOneMonthClamped("2026-12-31")).toBe("2027-01-31");
    expect(addOneMonthClamped("2026-01-31")).toBe("2026-02-28");
    expect(addOneMonthClamped("2028-01-31")).toBe("2028-02-29");
    expect(addOneMonthClamped("2026-03-31")).toBe("2026-04-30");
    expect(addOneMonthClamped("2026-12-01")).toBe("2027-01-01");
    expect(() => addOneMonthClamped("2026-13-01")).toThrow();
  });

  it("creates a deterministic next occurrence id and resets status/paid link", () => {
    const bill = fixtureBill("salario-31");
    const next = nextOccurrenceBill(bill);
    expect(next).not.toBeNull();
    if (!next) return;
    expect(next.id).toBe("salario-31-2027-01");
    expect(next.dueOn).toBe("2027-01-31");
    expect(next.status).toBe("aberto");
    expect(next.paidTransactionId).toBeNull();
    expect(next.kind).toBe(bill.kind);
    expect(next.description).toBe(bill.description);
    expect(next.amountMinCents).toBe(bill.amountMinCents);
    expect(next.amountMaxCents).toBe(bill.amountMaxCents);
    expect(next.precision).toBe(bill.precision);
    expect(next.recurrence).toBe("monthly");
    expect(next.priority).toBe(bill.priority);
    // deterministic: same input → same id/hash (no duplicate on retry)
    expect(nextOccurrenceBill(bill)?.id).toBe(next.id);
  });

  it("strips an existing -YYYY-MM suffix so occurrence chains do not stack", () => {
    expect(billBaseId("salario-31-2027-01")).toBe("salario-31");
    expect(billBaseId("acordo-criminal")).toBe("acordo-criminal");
    const occurrence = openBill({
      id: "salario-31-2027-01",
      amountMinCents: 242_293,
      amountMaxCents: 242_293,
      precision: "exact",
      dueOn: "2027-01-31",
      recurrence: "monthly",
    });
    const next = nextOccurrenceBill(occurrence);
    expect(next?.id).toBe("salario-31-2027-02");
    expect(next?.dueOn).toBe("2027-02-28");
  });
});

describe("parsePayBillForm / parsePayFlash", () => {
  it("parses a valid form with optional amount and blank category", () => {
    const parsed = parsePayBillForm(
      formData({
        billId: "salario-31",
        accountId: ACCOUNT_ID,
        occurredOn: "2026-12-31",
        amount: "",
        categoryId: "",
      }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.amountCents).toBeNull();
      expect(parsed.data.categoryId).toBeNull();
    }
  });

  it("converts pt-BR amount text to cents and rejects junk", () => {
    expect(parsePayAmountInput("1.234,56")).toBe(123_456);
    expect(parsePayAmountInput("R$ 300,00")).toBe(30_000);
    expect(parsePayAmountInput("400")).toBe(40_000);
    expect(parsePayAmountInput("12,345")).toBeNull();
    expect(parsePayAmountInput("-5")).toBeNull();
    expect(parsePayAmountInput("abc")).toBeNull();

    const bad = parsePayBillForm(
      formData({
        billId: "energia",
        accountId: ACCOUNT_ID,
        occurredOn: "2026-12-05",
        amount: "abc",
        categoryId: "",
      }),
    );
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.fieldErrors.amount).toBeDefined();
  });

  it("requires a uuid account and a real ISO date", () => {
    const bad = parsePayBillForm(
      formData({
        billId: "energia",
        accountId: "not-a-uuid",
        occurredOn: "2026-02-31",
        amount: "",
      }),
    );
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.fieldErrors.accountId).toBeDefined();
      expect(bad.fieldErrors.occurredOn).toBeDefined();
    }
  });

  it("parses the post-redirect flash and drops junk", () => {
    expect(parsePayFlash({})).toBeNull();
    expect(parsePayFlash({ pago: "salario-31" })).toEqual({ paidBillId: "salario-31" });
    expect(
      parsePayFlash({
        pago: "salario-31",
        prox: "salario-31-2027-01",
        proxVenc: "2027-01-31",
      }),
    ).toEqual({
      paidBillId: "salario-31",
      nextBillId: "salario-31-2027-01",
      nextDueOn: "2027-01-31",
    });
    expect(parsePayFlash({ pago: "x", proxVenc: "not-a-date" })).toEqual({
      paidBillId: "x",
    });
  });

  it("todayIsoDate returns a valid America/Sao_Paulo ISO date", () => {
    const today = todayIsoDate(new Date("2026-12-18T02:30:00Z"));
    expect(today).toBe("2026-12-17"); // 23:30 in Sao Paulo (UTC-3)
  });
});
