import { describe, expect, it } from "vitest";
import {
  type AssistantFactsInput,
  buildAssistantFacts,
} from "@/features/assistant/domain/facts";
import { buildAssistantFocusPlan } from "@/features/assistant/focus";
import { buildDashboardFocusPlan } from "@/features/dashboard/focus";
import { buildDashboardSnapshot } from "@/features/dashboard/snapshot";

const dashboardInput = {
  accounts: [
    {
      id: "a1",
      name: "Banco",
      kind: "bank" as const,
      usable: true,
      outside_balance: false,
      opening_cents: 0,
    },
  ],
  categories: [{ id: "c1", name: "Mercado", direction: "out" as const }],
  transactions: [
    {
      id: "in-1",
      occurred_on: "2026-11-30",
      account_id: "a1",
      direction: "in" as const,
      amount_cents: 1_024_700,
      category_id: null,
      description: "Salário",
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
    },
    {
      id: "out-1",
      occurred_on: "2026-12-05",
      account_id: "a1",
      direction: "out" as const,
      amount_cents: 812_949,
      category_id: "c1",
      description: "Mercado do mês",
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
    },
  ],
  bills: [
    {
      id: "b-overdue",
      kind: "pagar" as const,
      description: "Energia",
      amount_min_cents: 8_000,
      amount_max_cents: 8_000,
      precision: "exact" as const,
      due_on: "2026-12-15",
      status: "aberto" as const,
      recurrence: "monthly" as const,
      source: null,
      note: null,
      priority: 1,
      paid_transaction_id: null,
    },
    {
      id: "b-today",
      kind: "pagar" as const,
      description: "Internet",
      amount_min_cents: 5_000,
      amount_max_cents: 5_000,
      precision: "exact" as const,
      due_on: "2026-12-18",
      status: "aberto" as const,
      recurrence: "monthly" as const,
      source: null,
      note: null,
      priority: 2,
      paid_transaction_id: null,
    },
    {
      id: "b-next",
      kind: "pagar" as const,
      description: "Luz",
      amount_min_cents: 12_000,
      amount_max_cents: 15_000,
      precision: "range" as const,
      due_on: "2026-12-20",
      status: "aberto" as const,
      recurrence: "monthly" as const,
      source: null,
      note: null,
      priority: 3,
      paid_transaction_id: null,
    },
  ],
  from: "2026-11-30",
  to: "2026-12-18",
};

describe("buildDashboardFocusPlan", () => {
  const snapshot = buildDashboardSnapshot(dashboardInput);

  it("maps snapshot urgency to a single overdue step and real wins", () => {
    const plan = buildDashboardFocusPlan(snapshot, null);
    expect(plan.nextStep.kind).toBe("pay-overdue");
    expect(plan.nextStep.title).toBe("Pague Energia");
    expect(plan.nextStep.focusKey).toBe("bill-b-overdue");
    expect(plan.progress.label).toBe("Sobrou 21% do que entrou");
    expect(plan.wins.map((win) => win.id)).toEqual(["net", "categorized", "under"]);
  });

  it("uses the assistant goal target when provided", () => {
    const plan = buildDashboardFocusPlan(snapshot, {
      targetCents: 500_000,
      uncategorizedCount: 0,
      suggestionCount: 0,
      openBillsCount: 3,
    });
    expect(plan.progress.label).toBe("Meta de guardar R$ 5.000,00");
    expect(plan.progress.tone).toBe("info");
    expect(plan.progress.percent).toBe(42);
  });

  it("suppresses the overdue step when the snapshot has no bills", () => {
    const clean = buildDashboardSnapshot({ ...dashboardInput, bills: [] });
    const plan = buildDashboardFocusPlan(clean, {
      targetCents: null,
      uncategorizedCount: 0,
      suggestionCount: 0,
      openBillsCount: 0,
    });
    expect(plan.nextStep.kind).toBe("register");
  });
});

const assistantInput: AssistantFactsInput = {
  today: "2026-12-20",
  profile: {
    displayName: "Ana",
    age: 34,
    maritalStatus: "stable_union",
    householdSize: 3,
    incomeContributors: "eu e meu companheiro",
    monthlyIncomeCents: 500_000,
    goals: ["save"],
    notificationPreference: "whatsapp",
  },
  accounts: [
    {
      id: "a1",
      name: "Conta Corrente",
      kind: "bank",
      usable: true,
      outside_balance: false,
      opening_cents: 100_000,
    },
  ],
  categories: [{ id: "cat_mercado", name: "Mercado", direction: "out" }],
  transactions: [
    {
      id: "t1",
      occurred_on: "2026-12-01",
      account_id: "a1",
      direction: "in",
      amount_cents: 500_000,
      category_id: null,
      description: "Salário",
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
    },
    {
      id: "t2",
      occurred_on: "2026-12-05",
      account_id: "a1",
      direction: "out",
      amount_cents: 120_000,
      category_id: null,
      description: "Supermercado Extra",
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
    },
  ],
  bills: [
    {
      id: "b-overdue",
      kind: "pagar",
      description: "Energia",
      amount_min_cents: 8_000,
      amount_max_cents: 8_000,
      due_on: "2026-12-18",
      status: "aberto",
      priority: 1,
    },
  ],
};

describe("buildAssistantFocusPlan", () => {
  it("builds a 31-day daily series whose sums equal the realized flow", () => {
    const facts = buildAssistantFacts(assistantInput);
    expect(facts.daily).toHaveLength(31);
    expect(facts.daily[0]?.date).toBe("2026-11-20");
    expect(facts.daily[facts.daily.length - 1]?.date).toBe("2026-12-20");
    const sum = (key: "entriesCents" | "exitsCents" | "netCents") =>
      facts.daily.reduce((total, point) => total + point[key], 0);
    expect(sum("entriesCents")).toBe(facts.flow.entriesCents);
    expect(sum("exitsCents")).toBe(facts.flow.exitsCents);
    expect(sum("netCents")).toBe(facts.flow.netCents);
    for (const point of facts.daily) {
      expect(point.netCents).toBe(point.entriesCents - point.exitsCents);
    }
  });

  it("maps profile target, overdue bills and suggestions", () => {
    const facts = buildAssistantFacts(assistantInput);
    expect(facts.classificationSuggestions).toHaveLength(1);
    const plan = buildAssistantFocusPlan(facts);
    expect(plan.nextStep.kind).toBe("pay-overdue");
    expect(plan.nextStep.title).toBe("Pague Energia");
    // target = 20% of R$ 5.000 income = R$ 1.000; net = R$ 3.800 → 380%.
    expect(plan.progress.label).toBe("Meta de guardar R$ 1.000,00 batida");
    expect(plan.progress.percent).toBe(380);
    expect(plan.wins[0]?.id).toBe("goal");
    expect(plan.wins.map((win) => win.id)).not.toContain("categorized");
  });

  it("drops the goal target when there is no profile and suggests categorization", () => {
    const facts = buildAssistantFacts({ ...assistantInput, profile: null, bills: [] });
    const plan = buildAssistantFocusPlan(facts);
    expect(plan.progress.label).toBe("Sobrou 76% do que entrou");
    expect(plan.nextStep.kind).toBe("categorize");
    expect(plan.nextStep.focusKey).toBe("suggestions");
  });
});
