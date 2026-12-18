import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BILL_STATUS_ORDER,
  buildContasView,
  buildOutsideCashPanel,
  compareBills,
  OUTSIDE_CASH_PLAN,
  parseContasFilters,
  priorityLabel,
  recurrenceLabel,
  statusLabel,
} from "@/app/contas/_lib/view";
import { parseContasCsv } from "@/lib/domain/bills";
import type { Bill } from "@/lib/domain/schemas";

const FIXTURES = resolve(
  fileURLToPath(new URL("../fixtures/financeiro/", import.meta.url)),
);
const bills = parseContasCsv(readFileSync(resolve(FIXTURES, "contas.csv"), "utf8"));

describe("parseContasFilters (TASK-6.1)", () => {
  it("accepts known statuses and drops unknown/array junk", () => {
    expect(parseContasFilters({})).toEqual({});
    expect(parseContasFilters({ status: "retido" })).toEqual({ status: "retido" });
    expect(parseContasFilters({ status: ["aberto", "pago"] })).toEqual({
      status: "aberto",
    });
    expect(parseContasFilters({ status: "invalido" })).toEqual({});
    expect(parseContasFilters({ status: "" })).toEqual({});
  });
});

describe("buildContasView (TASK-6.1)", () => {
  const view = buildContasView(bills);

  it("lists all 37 fixture bills in status groups", () => {
    expect(view.total).toBe(37);
    expect(view.visible).toBe(37);
    expect(view.groups.map((group) => group.status)).toEqual([...BILL_STATUS_ORDER]);
    expect(view.groups.reduce((sum, group) => sum + group.count, 0)).toBe(37);

    const groupedIds = view.groups.flatMap((group) => group.bills.map((bill) => bill.id));
    expect(new Set(groupedIds).size).toBe(37);
    expect(groupedIds.sort()).toEqual(bills.map((bill) => bill.id).sort());
  });

  it("keeps each group restricted to its status and sorted by priority then due date", () => {
    for (const group of view.groups) {
      for (const bill of group.bills) expect(bill.status).toBe(group.status);
      for (let index = 1; index < group.bills.length; index += 1) {
        const previous = group.bills[index - 1] as Bill;
        const current = group.bills[index] as Bill;
        expect(compareBills(previous, current)).toBeLessThanOrEqual(0);
      }
    }

    // Aberto: P1 first, soonest due first (comida-porco 19/12, salario-31 31/12).
    const aberto = view.groups.find((group) => group.status === "aberto");
    expect(aberto?.count).toBe(24);
    expect(aberto?.bills.slice(0, 3).map((bill) => bill.id)).toEqual([
      "comida-porco",
      "salario-31",
      "acordo-criminal",
    ]);
    expect(aberto?.bills.slice(0, 3).every((bill) => bill.priority === 1)).toBe(true);
    // Bills without due date sort after dated ones inside the same priority.
    const p1 = aberto?.bills.filter((bill) => bill.priority === 1) ?? [];
    const firstNullDue = p1.findIndex((bill) => bill.dueOn === null);
    expect(firstNullDue).toBeGreaterThan(0);
    expect(p1.slice(firstNullDue).every((bill) => bill.dueOn === null)).toBe(true);
  });

  it("marks outside-cash statuses and sums each group min–max without touching totals", () => {
    const outsideStatuses = view.groups
      .filter((group) => group.outsideCash)
      .map((group) => group.status);
    expect(outsideStatuses).toEqual(["a_renegociar", "retido", "condicional"]);

    const calotes = view.groups.find((group) => group.status === "a_renegociar");
    expect(calotes?.count).toBe(3);
    expect(calotes?.minCents).toBe(1_440_000);
    expect(calotes?.maxCents).toBe(1_460_000);

    const retido = view.groups.find((group) => group.status === "retido");
    expect(retido?.count).toBe(2);
    expect(retido?.minCents).toBe(1_500_000);
    expect(retido?.maxCents).toBe(1_500_000);
  });

  it("filters by status while keeping the full status counts", () => {
    const filtered = buildContasView(bills, { status: "retido" });
    expect(filtered.total).toBe(37);
    expect(filtered.visible).toBe(2);
    expect(filtered.groups).toHaveLength(1);
    expect(filtered.groups[0]?.status).toBe("retido");
    expect(filtered.groups[0]?.bills.map((bill) => bill.id)).toEqual([
      "acordo-trabalhista",
      "retido-judicial-contas",
    ]);
    expect(filtered.statusCounts.aberto).toBe(24);
    expect(filtered.statusCounts.retido).toBe(2);
  });

  it("renders an empty view for an empty ledger", () => {
    const empty = buildContasView([]);
    expect(empty.total).toBe(0);
    expect(empty.groups).toEqual([]);
  });

  it("exposes pt-BR labels for status, priority and recurrence", () => {
    expect(statusLabel("a_renegociar")).toBe("A renegociar");
    expect(priorityLabel(1)).toContain("máxima");
    expect(priorityLabel(3)).toContain("baixa");
    expect(recurrenceLabel("monthly")).toBe("Mensal");
    expect(recurrenceLabel("none")).toBe("Avulsa");
  });
});

describe("buildOutsideCashPanel (TASK-6.1 / §3.8)", () => {
  const panel = buildOutsideCashPanel(bills);

  it("has the four rule §3.8 blocks in a fixed order", () => {
    expect(panel.groups.map((group) => group.key)).toEqual([
      "bloqueados",
      "calotes",
      "condicional",
      "recebivel",
    ]);
  });

  it("derives bills-backed blocks from the database rows", () => {
    const bloqueados = panel.groups.find((group) => group.key === "bloqueados");
    expect(bloqueados?.minCents).toBe(1_750_000);
    expect(bloqueados?.maxCents).toBe(1_750_000);
    const acordo = bloqueados?.items.find((item) => item.key === "acordo-trabalhista");
    expect(acordo?.source).toBe("plano");
    expect(acordo?.billId).toBe("acordo-trabalhista");
    expect(acordo?.billStatus).toBe("retido");
    const contas = bloqueados?.items.find(
      (item) => item.key === "retido-judicial-contas",
    );
    expect(contas?.source).toBe("bills");
    expect(contas?.amountMinCents).toBe(650_000);

    const calotes = panel.groups.find((group) => group.key === "calotes");
    expect(calotes?.items.map((item) => item.key).sort()).toEqual([
      "aluguel-dez",
      "caucao-2",
      "energia",
    ]);
    expect(calotes?.items.every((item) => item.source === "bills")).toBe(true);
    expect(calotes?.minCents).toBe(1_440_000);
    expect(calotes?.maxCents).toBe(1_460_000);

    const condicional = panel.groups.find((group) => group.key === "condicional");
    expect(condicional?.minCents).toBe(930_000);
    expect(condicional?.items[0]?.billId).toBe("emprestimo-carro-garantia");

    const recebivel = panel.groups.find((group) => group.key === "recebivel");
    expect(recebivel?.minCents).toBe(270_000);
    expect(recebivel?.maxCents).toBe(324_000);
    expect(recebivel?.items[0]?.billId).toBe("carro-atrasado");
  });

  it("totals the panel without leaking into any saldo/KPI", () => {
    expect(panel.minCents).toBe(4_390_000);
    expect(panel.maxCents).toBe(4_464_000);
    expect(panel.hasStaticItems).toBe(true);
    expect(panel.hasBillItems).toBe(true);

    // Adding an unrelated open bill must not change the outside-cash panel.
    const extra: Bill = {
      ...(bills[0] as Bill),
      id: "extra-aberto",
      description: "Conta comum em aberto",
      status: "aberto",
      amountMinCents: 99_900,
      amountMaxCents: 99_900,
    };
    const withExtra = buildOutsideCashPanel([...bills, extra]);
    expect(withExtra.minCents).toBe(panel.minCents);
    expect(withExtra.maxCents).toBe(panel.maxCents);
  });

  it("falls back to the plan's known items when the ledger has no bills", () => {
    const fallback = buildOutsideCashPanel([]);
    expect(fallback.groups.map((group) => group.key)).toEqual([
      "bloqueados",
      "calotes",
      "condicional",
      "recebivel",
    ]);
    expect(fallback.groups.map((group) => group.minCents)).toEqual([
      OUTSIDE_CASH_PLAN.acordoRetidoCents + OUTSIDE_CASH_PLAN.contasRetidasCents,
      OUTSIDE_CASH_PLAN.calotesCents,
      OUTSIDE_CASH_PLAN.condicionalCents,
      OUTSIDE_CASH_PLAN.recebivelLeandroMinCents,
    ]);
    expect(fallback.groups.map((group) => group.maxCents)).toEqual([
      1_750_000,
      1_450_000,
      930_000,
      OUTSIDE_CASH_PLAN.recebivelLeandroMaxCents,
    ]);
    expect(fallback.groups.every((group) => group.hasStaticItems)).toBe(true);
    expect(fallback.hasStaticItems).toBe(true);
    expect(fallback.hasBillItems).toBe(false);
  });
});
