import { describe, expect, it } from "vitest";
import {
  type AssistantFactsInput,
  buildAssistantFacts,
  type FactsCategoryRow,
  suggestCategory,
} from "@/features/assistant/domain/facts";
import { answerWithRules, buildInsights } from "@/features/assistant/domain/insights";

const CATEGORIES: FactsCategoryRow[] = [
  { id: "cat_mercado", name: "Mercado", direction: "out" },
  { id: "cat_food", name: "Alimentação", direction: "out" },
  { id: "cat_home", name: "Moradia", direction: "out" },
  { id: "cat_in", name: "Salário", direction: "in" },
];

const INPUT: AssistantFactsInput = {
  today: "2026-12-20",
  profile: {
    displayName: "Ana",
    age: 34,
    maritalStatus: "stable_union",
    householdSize: 3,
    incomeContributors: "eu e meu companheiro",
    monthlyIncomeCents: 500000,
    goals: ["save", "pay_debt"],
    notificationPreference: "whatsapp",
  },
  accounts: [
    {
      id: "a1",
      name: "Conta Corrente",
      kind: "bank",
      usable: true,
      outside_balance: false,
      opening_cents: 100000,
    },
  ],
  categories: CATEGORIES,
  transactions: [
    {
      id: "t1",
      occurred_on: "2026-12-01",
      account_id: "a1",
      direction: "in",
      amount_cents: 500000,
      category_id: "cat_in",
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
      amount_cents: 120000,
      category_id: null,
      description: "Supermercado Extra",
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
    },
    {
      id: "t3",
      occurred_on: "2026-12-15",
      account_id: "a1",
      direction: "out",
      amount_cents: 30000,
      category_id: "cat_food",
      description: "Restaurante",
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
    },
    {
      id: "t4",
      occurred_on: "2026-12-18",
      account_id: "a1",
      direction: "out",
      amount_cents: 150000,
      category_id: "cat_home",
      description: "Aluguel",
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
    },
  ],
  bills: [
    {
      id: "b1",
      kind: "pagar",
      description: "Internet",
      amount_min_cents: 5000,
      amount_max_cents: 5000,
      due_on: "2026-12-21",
      status: "aberto",
      priority: 2,
    },
    {
      id: "b2",
      kind: "pagar",
      description: "Energia",
      amount_min_cents: 8000,
      amount_max_cents: 8000,
      due_on: "2026-12-18",
      status: "aberto",
      priority: 1,
    },
    {
      id: "b3",
      kind: "pagar",
      description: "Paga",
      amount_min_cents: 9000,
      amount_max_cents: 9000,
      due_on: "2026-12-22",
      status: "pago",
      priority: 3,
    },
  ],
};

describe("assistant facts", () => {
  it("computes real numbers from the user's rows", () => {
    const facts = buildAssistantFacts(INPUT);
    expect(facts.period).toEqual({ from: "2026-11-20", to: "2026-12-20" });
    expect(facts.balance.availableCents).toBe(300000);
    expect(facts.flow.entriesCents).toBe(500000);
    expect(facts.flow.exitsCents).toBe(300000);
    expect(facts.flow.netCents).toBe(200000);
    expect(facts.topCategory?.name).toBe("Moradia");
    expect(facts.topCategory?.share).toBeCloseTo(0.5);
    expect(facts.uncategorizedCount).toBe(1);
    expect(facts.classificationSuggestions).toEqual([
      {
        transactionId: "t2",
        description: "Supermercado Extra",
        occurredOn: "2026-12-05",
        amountCents: 120000,
        categoryId: "cat_mercado",
        categoryName: "Mercado",
      },
    ]);
    expect(facts.overdueBillsCount).toBe(1);
    expect(facts.bills.map((bill) => bill.description)).toEqual(["Energia", "Internet"]);
    expect(facts.spendingSpike).not.toBeNull();
    expect(facts.spendingSpike?.latestWeekCents).toBe(180000);
    expect(facts.goalPlan).toEqual({
      monthlyBasisCents: 500000,
      targetPercent: 20,
      targetCents: 100000,
      goals: ["save", "pay_debt"],
    });
  });

  it("produces deterministic insights with the real values", () => {
    const facts = buildAssistantFacts(INPUT);
    const insights = buildInsights(facts);
    const ids = insights.map((insight) => insight.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "balance",
        "flow",
        "top-category",
        "spending-spike",
        "bills-overdue",
        "uncategorized",
        "goal-plan",
      ]),
    );
    const balance = insights.find((insight) => insight.id === "balance");
    expect(balance?.body).toContain("R$ 3.000,00");
  });

  it("answers rule questions grounded on the user's data", () => {
    const facts = buildAssistantFacts(INPUT);
    const insights = buildInsights(facts);

    expect(answerWithRules("Qual é o meu saldo disponível?", facts, insights)).toContain(
      "R$ 3.000,00",
    );
    expect(answerWithRules("Onde estou gastando mais?", facts, insights)).toContain(
      "Moradia",
    );
    expect(
      answerWithRules("Quais contas vencem esta semana?", facts, insights),
    ).toContain("Energia");
    expect(answerWithRules("Qual plano para meus objetivos?", facts, insights)).toContain(
      "R$ 1.000,00",
    );
    expect(answerWithRules("Oi, me dá um resumo", facts, insights)).toContain("Ana");
  });

  it("handles an account with zero data", () => {
    const facts = buildAssistantFacts({
      today: "2026-12-20",
      profile: null,
      accounts: [],
      categories: [],
      transactions: [],
      bills: [],
    });
    expect(facts.balance.availableCents).toBe(0);
    expect(facts.flow.netCents).toBe(0);
    const insights = buildInsights(facts);
    expect(insights[0]?.id).toBe("empty");
    expect(answerWithRules("qual meu saldo?", facts, insights)).toContain(
      "ainda não tem lançamentos",
    );
  });

  it("suggests categories by keyword and by category name", () => {
    expect(suggestCategory("UBER TRIP 12/12", CATEGORIES)).toBeNull();
    expect(
      suggestCategory("Uber viagem", [
        ...CATEGORIES,
        { id: "cat_transp", name: "Transporte", direction: "out" },
      ])?.id,
    ).toBe("cat_transp");
    expect(suggestCategory("Padaria do bairro", CATEGORIES)?.id).toBe("cat_mercado");
    expect(suggestCategory("Restaurante da esquina", CATEGORIES)?.id).toBe("cat_food");
    expect(suggestCategory("Transferência recebida", CATEGORIES)).toBeNull();
  });
});
