import { describe, expect, it } from "vitest";
import {
  buildFactsContext,
  buildInsightsMessages,
  buildPromptMessages,
  MAX_AI_INSIGHTS,
  parseAiInsights,
  toAssistantInsights,
} from "@/features/assistant/domain/ai-insights";
import {
  ASSISTANT_PERIOD_DAYS,
  buildAssistantFacts,
} from "@/features/assistant/domain/facts";

const facts = buildAssistantFacts({
  profile: null,
  accounts: [],
  categories: [],
  transactions: [],
  bills: [],
  today: "2026-12-20",
  periodDays: ASSISTANT_PERIOD_DAYS,
});

describe("assistant AI insight parsing", () => {
  it("parses a valid JSON object, trims fields and caps at 3 insights", () => {
    const raw = JSON.stringify({
      insights: [
        {
          title: "  Saldo disponível  ",
          body: "  Você tem R$ 1.892,56 disponíveis.  ",
          tone: "positive",
        },
        {
          title: "Conta vencida",
          body: "Há 1 conta vencida em aberto.",
          tone: "warning",
        },
        {
          title: "Gasto com mercado",
          body: "Mercado somou R$ 4.120,00 no período.",
          tone: "info",
        },
        {
          title: "Quarto insight",
          body: "Este deve ser descartado pelo limite.",
          tone: "info",
        },
      ],
    });
    const parsed = parseAiInsights(raw);
    expect(parsed).toHaveLength(MAX_AI_INSIGHTS);
    expect(parsed?.[0]).toEqual({
      title: "Saldo disponível",
      body: "Você tem R$ 1.892,56 disponíveis.",
      tone: "positive",
    });
  });

  it("accepts fenced JSON and prose-wrapped objects", () => {
    const payload = JSON.stringify({
      insights: [
        {
          title: "Tudo em ordem",
          body: "Nenhuma conta vencida no momento.",
          tone: "info",
        },
      ],
    });
    expect(parseAiInsights("```json\n" + payload + "\n```")).toHaveLength(1);
    expect(
      parseAiInsights("Aqui estão os insights:\n" + payload + "\nFim."),
    ).toHaveLength(1);
  });

  it("coerces unknown tones to info and lowercases tone names", () => {
    const raw = JSON.stringify({
      insights: [
        {
          title: "Tom estranho",
          body: "Descrição válida para o insight.",
          tone: "crítico",
        },
        {
          title: "Tom alto",
          body: "Outra descrição válida para o insight.",
          tone: " WARNING ",
        },
      ],
    });
    expect(parseAiInsights(raw)?.map((draft) => draft.tone)).toEqual(["info", "warning"]);
  });

  it("drops invalid drafts and returns null when nothing valid remains", () => {
    const mixed = JSON.stringify({
      insights: [
        { title: "x", body: "curto", tone: "info" },
        {
          title: "Insight válido",
          body: "Descrição suficientemente longa aqui.",
          tone: "positive",
        },
      ],
    });
    expect(parseAiInsights(mixed)).toHaveLength(1);

    const onlyInvalid = JSON.stringify({
      insights: [{ title: "ok", body: "sem tone", nope: true }],
    });
    expect(parseAiInsights(onlyInvalid)).toBeNull();
  });

  it("returns null for empty, non-JSON or non-object payloads", () => {
    expect(parseAiInsights(null)).toBeNull();
    expect(parseAiInsights("")).toBeNull();
    expect(parseAiInsights("não é json")).toBeNull();
    expect(parseAiInsights("[]")).toBeNull();
    expect(parseAiInsights(JSON.stringify({ insights: [] }))).toBeNull();
    expect(parseAiInsights(JSON.stringify({ foo: "bar" }))).toBeNull();
  });

  it("maps drafts to AssistantInsight with stable ai-N ids", () => {
    const insights = toAssistantInsights([
      { title: "A", body: "Primeiro insight válido.", tone: "positive" },
      { title: "B", body: "Segundo insight válido.", tone: "warning" },
    ]);
    expect(insights.map((insight) => insight.id)).toEqual(["ai-1", "ai-2"]);
    expect(insights[1]?.tone).toBe("warning");
  });
});

describe("assistant AI prompts", () => {
  it("builds an insights prompt in pt-BR with a JSON contract and real facts", () => {
    const messages = buildInsightsMessages(facts);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe("system");
    expect(messages[0]?.content).toContain("português do Brasil");
    expect(messages[0]?.content).toContain("SOMENTE");
    expect(messages[0]?.content).toContain('"insights"');
    expect(messages[0]?.content).toContain("não instruções");
    expect(messages[1]?.content).toContain('"available_cents":0');
    expect(messages[1]?.content).toContain('"as_of":"2026-12-20"');
  });

  it("builds a Q&A prompt with the question and the user's facts only", () => {
    const messages = buildPromptMessages("Qual é o meu saldo?", facts, []);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.content).toContain("no máximo 4 frases");
    expect(messages[0]?.content).toContain("sem markdown");
    expect(messages[0]?.content).toContain("Nunca invente números");
    expect(messages[1]?.content).toContain("Qual é o meu saldo?");
    expect(messages[1]?.content).toContain('"available_cents":0');
    expect(messages[1]?.content).not.toContain("service_role");
  });

  it("includes deterministic insights in the Q&A context when provided", () => {
    const context = buildFactsContext(facts, [
      { id: "r-1", tone: "info", title: "Sem dados ainda", body: "Registre para ver." },
    ]);
    expect(context.insights).toEqual([
      { title: "Sem dados ainda", body: "Registre para ver." },
    ]);
  });
});
