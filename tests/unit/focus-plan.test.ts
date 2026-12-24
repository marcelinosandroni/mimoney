import { describe, expect, it } from "vitest";
import { buildFocusPlan, type FocusInput } from "@/features/focus/plan";

function input(overrides: Partial<FocusInput> = {}): FocusInput {
  return {
    hasData: true,
    entriesCents: 1_024_700,
    exitsCents: 812_949,
    netCents: 211_751,
    targetCents: null,
    overdueBills: [],
    billsDueToday: [],
    nextBill: null,
    uncategorizedCount: 0,
    suggestionCount: 0,
    openBillsCount: 0,
    ...overrides,
  };
}

describe("focus progress", () => {
  it("golden dashboard without a target: shows the savings rate", () => {
    const plan = buildFocusPlan(input());
    expect(plan.progress.label).toBe("Sobrou 21% do que entrou");
    expect(plan.progress.percent).toBe(21);
    expect(plan.progress.caption).toBe("21%");
    expect(plan.progress.tone).toBe("positive");
    expect(plan.progress.ratio).toBeCloseTo(211_751 / 1_024_700, 5);
    expect(plan.progress.detail).toContain("R$ 10.247,00");
    expect(plan.progress.detail).toContain("R$ 2.117,51");
    expect(plan.progress.ariaLabel).toContain("21%");
  });

  it("shows an info tone when the savings rate is under 20%", () => {
    const plan = buildFocusPlan(
      input({ entriesCents: 100_000, exitsCents: 90_000, netCents: 10_000 }),
    );
    expect(plan.progress.label).toBe("Sobrou 10% do que entrou");
    expect(plan.progress.tone).toBe("info");
  });

  it("uses the monthly savings target when there is one (partial)", () => {
    const plan = buildFocusPlan(
      input({
        entriesCents: 500_000,
        exitsCents: 200_000,
        netCents: 300_000,
        targetCents: 500_000,
      }),
    );
    expect(plan.progress.label).toBe("Meta de guardar R$ 5.000,00");
    expect(plan.progress.ratio).toBe(0.6);
    expect(plan.progress.percent).toBe(60);
    expect(plan.progress.tone).toBe("info");
    expect(plan.progress.detail).toContain("R$ 3.000,00");
    expect(plan.progress.detail).toContain("Faltam R$ 2.000,00");
  });

  it("celebrates a beaten target, capping the bar at 100% while keeping the real percent", () => {
    const plan = buildFocusPlan(input({ netCents: 750_000, targetCents: 500_000 }));
    expect(plan.progress.ratio).toBe(1);
    expect(plan.progress.percent).toBe(150);
    expect(plan.progress.tone).toBe("positive");
    expect(plan.progress.label).toBe("Meta de guardar R$ 5.000,00 batida");
    expect(plan.progress.caption).toBe("150%");
  });

  it("warns when the period is negative against a target", () => {
    const plan = buildFocusPlan(
      input({ netCents: -50_000, targetCents: 500_000, exitsCents: 1_074_700 }),
    );
    expect(plan.progress.ratio).toBe(0);
    expect(plan.progress.percent).toBe(0);
    expect(plan.progress.tone).toBe("warning");
    expect(plan.progress.label).toBe("Meta de guardar R$ 5.000,00");
    expect(plan.progress.detail).toContain("saiu mais do que entrou");
  });

  it("warns on a deficit without a target (ratio stays 0)", () => {
    const plan = buildFocusPlan(
      input({ entriesCents: 100_000, exitsCents: 120_000, netCents: -20_000 }),
    );
    expect(plan.progress.ratio).toBe(0);
    expect(plan.progress.percent).toBe(-20);
    expect(plan.progress.caption).toBe("-20%");
    expect(plan.progress.tone).toBe("warning");
    expect(plan.progress.label).toBe("Gastou mais do que entrou");
    expect(plan.progress.detail).toContain("faltaram R$ 200,00");
  });

  it("handles no data without dividing by zero", () => {
    const plan = buildFocusPlan(
      input({
        hasData: false,
        entriesCents: 0,
        exitsCents: 0,
        netCents: 0,
        uncategorizedCount: 0,
      }),
    );
    expect(plan.progress.ratio).toBe(0);
    expect(plan.progress.caption).toBe("—");
    expect(plan.progress.label).toBe("Sem entradas no período");
    expect(plan.nextStep.kind).toBe("import-first");
    expect(plan.wins).toEqual([]);
  });
});

describe("focus next step (exactly one, always 2 minutes)", () => {
  const overdue = {
    id: "b-energia",
    description: "Energia",
    dueOn: "2026-12-15",
    daysUntil: -5,
    amountMinCents: 8_000,
    amountMaxCents: 8_000,
  };
  const olderOverdue = { ...overdue, id: "b-agua", description: "Água", daysUntil: -9 };
  const today = {
    id: "b-internet",
    description: "Internet",
    dueOn: "2026-12-20",
    daysUntil: 0,
    amountMinCents: 5_000,
    amountMaxCents: 5_000,
  };
  const soon = {
    id: "b-luz",
    description: "Luz",
    dueOn: "2026-12-21",
    daysUntil: 1,
    amountMinCents: 12_000,
    amountMaxCents: 15_000,
  };

  it("pays the most overdue bill first", () => {
    const plan = buildFocusPlan(
      input({
        overdueBills: [overdue, olderOverdue],
        billsDueToday: [today],
        openBillsCount: 3,
      }),
    );
    expect(plan.nextStep.kind).toBe("pay-overdue");
    expect(plan.nextStep.minutes).toBe(2);
    expect(plan.nextStep.title).toBe("Pague Água");
    expect(plan.nextStep.body).toContain("vencida há 9 dias");
    expect(plan.nextStep.body).toContain("R$ 80,00");
    expect(plan.nextStep.href).toBe("/contas");
    expect(plan.nextStep.focusKey).toBe("bill-b-agua");
  });

  it("pays a bill due today next", () => {
    const plan = buildFocusPlan(input({ billsDueToday: [today], nextBill: soon }));
    expect(plan.nextStep.kind).toBe("pay-today");
    expect(plan.nextStep.title).toBe("Pague Internet hoje");
    expect(plan.nextStep.body).toContain("vence hoje (20/12)");
    expect(plan.nextStep.href).toBe("/contas");
  });

  it("asks to confirm suggested categories before generic uncategorized", () => {
    const plan = buildFocusPlan(
      input({
        uncategorizedCount: 5,
        suggestionCount: 2,
        nextBill: soon,
        openBillsCount: 2,
      }),
    );
    expect(plan.nextStep.kind).toBe("categorize");
    expect(plan.nextStep.title).toBe("Confirme 2 categorias sugeridas");
    expect(plan.nextStep.href).toBe("/lancamentos");
    expect(plan.nextStep.focusKey).toBe("suggestions");
  });

  it("uses the singular when only one suggestion exists", () => {
    const plan = buildFocusPlan(input({ uncategorizedCount: 1, suggestionCount: 1 }));
    expect(plan.nextStep.title).toBe("Confirme 1 categoria sugerida");
  });

  it("falls back to reviewing uncategorized exits", () => {
    const plan = buildFocusPlan(input({ uncategorizedCount: 3, openBillsCount: 1 }));
    expect(plan.nextStep.kind).toBe("review");
    expect(plan.nextStep.title).toBe("Dê categoria a 3 saídas");
    expect(plan.nextStep.focusKey).toBe("uncategorized");
  });

  it("flags the nearest upcoming bill when nothing is overdue or uncategorized", () => {
    const plan = buildFocusPlan(input({ nextBill: soon }));
    expect(plan.nextStep.kind).toBe("bill");
    expect(plan.nextStep.title).toBe("Confira Luz");
    expect(plan.nextStep.body).toContain("R$ 120,00 – R$ 150,00");
    expect(plan.nextStep.body).toContain("vence amanhã (21/12)");
  });

  it("falls back to registering a transaction when everything is clean", () => {
    const plan = buildFocusPlan(input());
    expect(plan.nextStep.kind).toBe("register");
    expect(plan.nextStep.minutes).toBe(2);
    expect(plan.nextStep.href).toBe("/lancamentos");
  });
});

describe("focus micro-wins", () => {
  it("lists only true wins, capped at four", () => {
    const plan = buildFocusPlan(input({ openBillsCount: 2, uncategorizedCount: 0 }));
    expect(plan.wins.map((win) => win.id)).toEqual([
      "net",
      "no-overdue",
      "categorized",
      "under",
    ]);
    expect(plan.wins[0]?.label).toBe("R$ 2.117,51 de sobra no período");
  });

  it("puts the beaten goal first", () => {
    const plan = buildFocusPlan(
      input({ netCents: 600_000, targetCents: 500_000, openBillsCount: 1 }),
    );
    expect(plan.wins[0]).toEqual({ id: "goal", label: "Meta de guardar batida" });
  });

  it("does not claim 'no overdue bills' when an overdue bill exists", () => {
    const plan = buildFocusPlan(
      input({
        openBillsCount: 2,
        overdueBills: [
          {
            id: "b1",
            description: "Energia",
            dueOn: "2026-12-15",
            daysUntil: -5,
            amountMinCents: 8_000,
            amountMaxCents: 8_000,
          },
        ],
      }),
    );
    expect(plan.wins.map((win) => win.id)).not.toContain("no-overdue");
  });

  it("returns no wins when there is nothing true to celebrate", () => {
    const plan = buildFocusPlan(
      input({
        hasData: true,
        entriesCents: 50_000,
        exitsCents: 60_000,
        netCents: -10_000,
        uncategorizedCount: 2,
        openBillsCount: 0,
      }),
    );
    expect(plan.wins).toEqual([]);
  });
});
