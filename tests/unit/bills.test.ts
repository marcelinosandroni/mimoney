import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CONTAS_CSV_COLUMNS,
  normalizeBillKind,
  normalizeBillPrecision,
  normalizeBillPriority,
  normalizeBillRecurrence,
  normalizeBillStatus,
  parseBillRow,
  parseBrlToCents,
  parseContasCsv,
  parseCsvRows,
} from "@/lib/domain/bills";
import { Bill } from "@/lib/domain/schemas";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CONTAS_CSV = resolve(REPO_ROOT, "tests/fixtures/financeiro/contas.csv");
const csv = readFileSync(CONTAS_CSV, "utf8");
const bills = parseContasCsv(csv);
const byId = new Map(bills.map((bill) => [bill.id, bill]));

function countBy<T extends string>(values: T[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

describe("parseBrlToCents", () => {
  it("converts BRL decimal strings to integer cents without float math", () => {
    expect(parseBrlToCents("21.21")).toBe(2121);
    expect(parseBrlToCents("2422.93")).toBe(242293);
    expect(parseBrlToCents("3000")).toBe(300000);
    expect(parseBrlToCents("0")).toBe(0);
    expect(parseBrlToCents("0.1")).toBe(10);
    expect(parseBrlToCents("1200,56")).toBe(120056);
    expect(parseBrlToCents("1.234,56")).toBe(123456);
    expect(parseBrlToCents(" R$ 691 ")).toBe(69100);
    expect(Number.isInteger(parseBrlToCents("2422.93"))).toBe(true);
  });

  it("rejects floats with more than 2 decimals, junk and negatives", () => {
    for (const bad of ["12.345", "1,2345", "abc", "", "-10.00", "12.", "1.2.3"]) {
      expect(() => parseBrlToCents(bad)).toThrow();
    }
  });
});

describe("parseCsvRows", () => {
  it("handles quoted commas, escaped quotes and CRLF", () => {
    const rows = parseCsvRows('a,b\r\n"x, y","he said ""oi"""\r\n1,2\r\n');
    expect(rows).toEqual([
      ["a", "b"],
      ["x, y", 'he said "oi"'],
      ["1", "2"],
    ]);
  });

  it("throws on an unterminated quote", () => {
    expect(() => parseCsvRows('a,b\n"open,1')).toThrow(/unterminated/i);
  });
});

describe("normalizers", () => {
  it("maps CSV precision labels to the bill_precision enum", () => {
    expect(normalizeBillPrecision("exato")).toBe("exact");
    expect(normalizeBillPrecision("estimado")).toBe("estimate");
    expect(normalizeBillPrecision("faixa")).toBe("range");
    expect(() => normalizeBillPrecision("meio")).toThrow();
  });

  it("maps CSV statuses, including descontado -> pago and calote -> a_renegociar", () => {
    expect(normalizeBillStatus("aberto")).toBe("aberto");
    expect(normalizeBillStatus("recebido")).toBe("recebido");
    expect(normalizeBillStatus("condicional")).toBe("condicional");
    expect(normalizeBillStatus("retido")).toBe("retido");
    expect(normalizeBillStatus("zerado")).toBe("zerado");
    expect(normalizeBillStatus("descontado")).toBe("pago");
    expect(normalizeBillStatus("calote")).toBe("a_renegociar");
    expect(normalizeBillStatus(" A_renegociar ")).toBe("a_renegociar");
  });

  it("rejects unknown statuses", () => {
    for (const bad of ["quitado", "pago_parcial", "", "caloteado"]) {
      expect(() => normalizeBillStatus(bad)).toThrow(/invalid bill status/);
    }
  });

  it("maps recurrence: mensal -> monthly; semanal/vazio -> none", () => {
    expect(normalizeBillRecurrence("mensal")).toBe("monthly");
    expect(normalizeBillRecurrence("")).toBe("none");
    expect(normalizeBillRecurrence("semanal")).toBe("none");
    expect(() => normalizeBillRecurrence("anual")).toThrow();
  });

  it("clamps priority into 1..3 and rejects non-numeric values", () => {
    expect(normalizeBillPriority("0")).toBe(1);
    expect(normalizeBillPriority("1")).toBe(1);
    expect(normalizeBillPriority("2")).toBe(2);
    expect(normalizeBillPriority("3")).toBe(3);
    expect(normalizeBillPriority("4")).toBe(3);
    expect(normalizeBillPriority("5")).toBe(3);
    for (const bad of ["", "alta", "-1", "2.5"]) {
      expect(() => normalizeBillPriority(bad)).toThrow();
    }
  });

  it("validates bill kind", () => {
    expect(normalizeBillKind("pagar")).toBe("pagar");
    expect(normalizeBillKind("receber")).toBe("receber");
    expect(() => normalizeBillKind("transferir")).toThrow();
  });
});

describe("parseContasCsv on the contas.csv fixture", () => {
  it("parses all 37 rows with unique ids", () => {
    expect(bills).toHaveLength(37);
    expect(byId.size).toBe(37);
    expect(new Set(bills.map((bill) => bill.id)).size).toBe(37);
  });

  it("every parsed bill validates against the Bill zod schema", () => {
    for (const bill of bills) {
      expect(Bill.safeParse(bill).success).toBe(true);
      expect(Number.isInteger(bill.amountMinCents)).toBe(true);
      expect(Number.isInteger(bill.amountMaxCents)).toBe(true);
      expect(bill.amountMaxCents).toBeGreaterThanOrEqual(bill.amountMinCents);
      expect(bill.priority).toBeGreaterThanOrEqual(1);
      expect(bill.priority).toBeLessThanOrEqual(3);
    }
  });

  it("splits 23 bills to pay and 14 to receive", () => {
    expect(countBy(bills.map((bill) => bill.kind))).toEqual({ pagar: 23, receber: 14 });
  });

  it("normalizes statuses (descontado -> pago, calote -> a_renegociar)", () => {
    expect(countBy(bills.map((bill) => bill.status))).toEqual({
      aberto: 24,
      recebido: 4,
      pago: 2,
      retido: 2,
      condicional: 1,
      zerado: 1,
      a_renegociar: 3,
    });
  });

  it("normalizes precision and recurrence", () => {
    expect(countBy(bills.map((bill) => bill.precision))).toEqual({
      exact: 22,
      estimate: 12,
      range: 3,
    });
    expect(countBy(bills.map((bill) => bill.recurrence))).toEqual({
      none: 22,
      monthly: 15,
    });
  });

  it("clamps priorities into 1..3", () => {
    expect(countBy(bills.map((bill) => String(bill.priority)))).toEqual({
      "1": 12,
      "2": 9,
      "3": 16,
    });
  });

  it("sums every amount_max_cents in cents", () => {
    const total = bills.reduce((sum, bill) => sum + bill.amountMaxCents, 0);
    expect(total).toBe(10803414);
  });

  it("parses the priority-1 criminal settlement bill", () => {
    expect(byId.get("acordo-criminal")).toEqual({
      id: "acordo-criminal",
      kind: "pagar",
      description: "Acordo processo criminal",
      amountMinCents: 300000,
      amountMaxCents: 300000,
      precision: "exact",
      dueOn: "2027-01-15",
      status: "aberto",
      recurrence: "monthly",
      source: "informado pelo usuário 11/12",
      note: "PRIORIDADE MÁXIMA — risco de prisão se atrasar. R$ 3.000 todo dia 15, a partir de 15/01/2027.",
      priority: 1,
      paidTransactionId: null,
    });
  });

  it("converts decimal CSV amounts to integer cents (dental, salario-31, bolsa-familia)", () => {
    expect(byId.get("dental")).toMatchObject({
      amountMinCents: 2121,
      amountMaxCents: 2121,
      status: "pago",
      priority: 3,
    });
    expect(byId.get("salario-31")).toMatchObject({
      amountMinCents: 242293,
      amountMaxCents: 242293,
      kind: "receber",
      status: "aberto",
      recurrence: "monthly",
      dueOn: "2026-12-31",
      priority: 1,
    });
    expect(byId.get("bolsa-familia")?.amountMaxCents).toBe(69100);
  });

  it("keeps range bills with distinct min/max", () => {
    expect(byId.get("energia")).toMatchObject({
      amountMinCents: 40000,
      amountMaxCents: 60000,
      precision: "range",
      status: "a_renegociar",
      priority: 3,
    });
    expect(byId.get("carro-atrasado")).toMatchObject({
      amountMinCents: 270000,
      amountMaxCents: 324000,
      precision: "range",
      dueOn: "2026-12-05",
    });
    expect(byId.get("comida-base")).toMatchObject({
      amountMinCents: 6000,
      amountMaxCents: 10000,
      precision: "estimate",
      dueOn: null,
      priority: 1,
    });
  });

  it("keeps zeroed balances as zero cents and clamps priority 0 to 1", () => {
    expect(byId.get("alelo-saldo")).toMatchObject({
      kind: "receber",
      amountMinCents: 0,
      amountMaxCents: 0,
      status: "zerado",
      priority: 1,
      dueOn: null,
    });
  });

  it("preserves quoted descriptions and notes containing commas/quotes", () => {
    const salary = byId.get("salario-31");
    expect(salary?.description).toContain("INSS 988,09");
    expect(salary?.description).toContain("dental 21,21");
    expect(salary?.note).toContain("Líquido 2.422,93");

    const chickens = byId.get("galinhas-jean");
    expect(chickens?.description).toBe("3 galinhas + 1 galo (restante)");
    expect(chickens?.note).toBe(
      "Jean Carlos Bandeira Brito: total R$ 230; pago R$ 120 em 17/12; falta R$ 110, vence 18/12.",
    );
    expect(chickens).toMatchObject({
      amountMinCents: 11000,
      dueOn: "2026-12-18",
      // Reconciliation (§3.14) happens at import time, not in the CSV parser.
      status: "aberto",
      priority: 2,
    });
  });

  it("maps the weekly CSV recurrence to none (not representable in the schema)", () => {
    expect(byId.get("ponto-comercial")).toMatchObject({
      amountMinCents: 200000,
      recurrence: "none",
      priority: 2,
    });
  });

  it("keeps nullable fields null when the CSV cells are empty", () => {
    expect(byId.get("fiado-ana")).toMatchObject({
      dueOn: null,
      recurrence: "none",
      priority: 3,
      status: "aberto",
    });
    expect(byId.get("retido-judicial-contas")).toMatchObject({
      kind: "receber",
      amountMaxCents: 650000,
      status: "retido",
      dueOn: null,
      priority: 1,
    });
  });
});

describe("parseContasCsv validation", () => {
  const header = CONTAS_CSV_COLUMNS.join(",");

  it("rejects a row with an invalid status", () => {
    const bad = `${header}\n${[
      "pagar",
      "x",
      "Teste",
      "10",
      "10",
      "exato",
      "",
      "quitado",
      "",
      "",
      "",
      "2",
    ].join(",")}\n`;
    expect(() => parseContasCsv(bad)).toThrow(/invalid bill status/);
  });

  it("rejects a row with a float-like amount (12.345)", () => {
    const bad = `${header}\n${[
      "pagar",
      "x",
      "Teste",
      "12.345",
      "12.345",
      "exato",
      "",
      "aberto",
      "",
      "",
      "",
      "2",
    ].join(",")}\n`;
    expect(() => parseContasCsv(bad)).toThrow(/invalid BRL amount/);
  });

  it("rejects a header missing required columns", () => {
    expect(() => parseContasCsv("tipo,id,descricao\npagar,x,Teste\n")).toThrow(
      /missing column/,
    );
  });

  it("rejects duplicate ids", () => {
    const row = [
      "pagar",
      "x",
      "Teste",
      "10",
      "10",
      "exato",
      "",
      "aberto",
      "",
      "",
      "",
      "2",
    ];
    const duplicated = `${header}\n${row.join(",")}\n${row.join(",")}\n`;
    expect(() => parseContasCsv(duplicated)).toThrow(/duplicate bill id/);
  });

  it("rejects a priority that is not numeric", () => {
    const row = [
      "pagar",
      "x",
      "Teste",
      "10",
      "10",
      "exato",
      "",
      "aberto",
      "",
      "",
      "",
      "alta",
    ];
    expect(() => parseContasCsv(`${header}\n${row.join(",")}\n`)).toThrow(/priority/);
  });

  it("parseBillRow rejects a float in the CSV object and enforces max >= min", () => {
    expect(() =>
      parseBillRow({
        tipo: "pagar",
        id: "x",
        descricao: "Teste",
        valor_min: "10.123",
        valor_max: "10.12",
        precisao: "exato",
        vencimento: "",
        status: "aberto",
        recorrencia: "",
        fonte: "",
        obs: "",
        prioridade: "2",
      }),
    ).toThrow(/bill x/);

    expect(() =>
      parseBillRow({
        tipo: "pagar",
        id: "x",
        descricao: "Teste",
        valor_min: "100",
        valor_max: "50",
        precisao: "range",
        vencimento: "",
        status: "aberto",
        recorrencia: "",
        fonte: "",
        obs: "",
        prioridade: "2",
      }),
    ).toThrow(/bill x/);
  });
});
