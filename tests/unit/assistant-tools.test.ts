import { describe, expect, it, vi } from "vitest";
import {
  type AgentToolOutcome,
  type AssistantAction,
  runAssistantAgent,
} from "@/features/assistant/domain/agent";
import {
  ASSISTANT_TOOL_SPECS,
  amountFromArgs,
  buildAssistantSystemPrompt,
  parseBrlAmountToCents,
  parseToolCallArguments,
  resolveDateExpression,
  resolveMonthExpression,
} from "@/features/assistant/domain/tools";
import type { AiChatMessage, AiChatResult } from "@/lib/ai/provider";

const TODAY = "2026-12-21";

describe("assistant amount parsing (pt-BR BRL -> cents)", () => {
  it("parses plain reais, R$ formatted and thousands/decimal separators", () => {
    expect(parseBrlAmountToCents("160")).toBe(16000);
    expect(parseBrlAmountToCents("75")).toBe(7500);
    expect(parseBrlAmountToCents("15")).toBe(1500);
    expect(parseBrlAmountToCents("R$ 160,00")).toBe(16000);
    expect(parseBrlAmountToCents("R$ 1.234,56")).toBe(123456);
    expect(parseBrlAmountToCents("1.234,56")).toBe(123456);
    expect(parseBrlAmountToCents("160.5")).toBe(16050);
    expect(parseBrlAmountToCents("160,5")).toBe(16050);
    expect(parseBrlAmountToCents(160.5)).toBe(16050);
    expect(parseBrlAmountToCents(75)).toBe(7500);
  });

  it("rejects zero, negative, empty and malformed values", () => {
    expect(parseBrlAmountToCents("0")).toBeNull();
    expect(parseBrlAmountToCents("-10")).toBeNull();
    expect(parseBrlAmountToCents("")).toBeNull();
    expect(parseBrlAmountToCents("abc")).toBeNull();
    expect(parseBrlAmountToCents("1,2,3")).toBeNull();
    expect(parseBrlAmountToCents(0)).toBeNull();
  });

  it("amountFromArgs prefers amount_cents and falls back to amount", () => {
    expect(amountFromArgs({ amount_cents: 16000 })).toBe(16000);
    expect(amountFromArgs({ amount: "160" })).toBe(16000);
    expect(amountFromArgs({ amount: "160,00", amount_cents: 1 })).toBe(1);
    expect(amountFromArgs({})).toBeNull();
  });
});

describe("assistant date expressions", () => {
  it("resolves today/yesterday/tomorrow shortcuts", () => {
    expect(resolveDateExpression(undefined, TODAY)).toBe(TODAY);
    expect(resolveDateExpression("", TODAY)).toBe(TODAY);
    expect(resolveDateExpression("hj", TODAY)).toBe("2026-12-21");
    expect(resolveDateExpression("hoje", TODAY)).toBe("2026-12-21");
    expect(resolveDateExpression("amanhã", TODAY)).toBe("2026-12-22");
    expect(resolveDateExpression("amanha", TODAY)).toBe("2026-12-22");
    expect(resolveDateExpression("ontem", TODAY)).toBe("2026-12-20");
    expect(resolveDateExpression("depois de amanhã", TODAY)).toBe("2026-12-23");
  });

  it("accepts ISO and dd/mm[/yyyy] dates and rejects invalid ones", () => {
    expect(resolveDateExpression("2026-12-31", TODAY)).toBe("2026-12-31");
    expect(resolveDateExpression("31/12/2026", TODAY)).toBe("2026-12-31");
    expect(resolveDateExpression("31/12", TODAY)).toBe("2026-12-31");
    expect(resolveDateExpression("05/01", TODAY)).toBe("2026-01-05");
    expect(resolveDateExpression("32/01/2026", TODAY)).toBeNull();
    expect(resolveDateExpression("2026-02-30", TODAY)).toBeNull();
    expect(resolveDateExpression("qualquer coisa", TODAY)).toBeNull();
  });

  it("resolves month expressions to the first day", () => {
    expect(resolveMonthExpression(undefined, TODAY)).toBe("2026-12-01");
    expect(resolveMonthExpression("este mes", TODAY)).toBe("2026-12-01");
    expect(resolveMonthExpression("2027-02", TODAY)).toBe("2027-02-01");
    expect(resolveMonthExpression("02/2027", TODAY)).toBe("2027-02-01");
    expect(resolveMonthExpression("2026-02-30", TODAY)).toBeNull();
  });
});

describe("assistant tool specs", () => {
  const names = ASSISTANT_TOOL_SPECS.map((spec) => spec.function.name);

  it("exposes write tools for every financial entity", () => {
    for (const expected of [
      "list_accounts",
      "create_account",
      "update_account",
      "delete_account",
      "list_categories",
      "create_category",
      "update_category",
      "delete_category",
      "list_transactions",
      "create_transaction",
      "update_transaction",
      "delete_transaction",
      "list_bills",
      "create_bill",
      "update_bill",
      "delete_bill",
      "mark_bill_paid",
      "list_budgets",
      "create_budget",
      "update_budget",
      "delete_budget",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("every spec is an OpenAI function tool with an object parameter schema", () => {
    for (const spec of ASSISTANT_TOOL_SPECS) {
      expect(spec.type).toBe("function");
      expect(spec.function.description.length).toBeGreaterThan(10);
      expect(spec.function.parameters.type).toBe("object");
    }
  });

  it("system prompt forbids refusing writes and names today", () => {
    const prompt = buildAssistantSystemPrompt(TODAY);
    expect(prompt).toContain(TODAY);
    expect(prompt).toContain("NUNCA diga que não consegue");
    expect(prompt).toContain("create_bill");
    expect(prompt).toContain("total");
  });
});

describe("parseToolCallArguments", () => {
  it("parses JSON strings and objects with zod validation", () => {
    const parsed = parseToolCallArguments(
      "create_bill",
      JSON.stringify({
        description: "carne GDA",
        amount: "160",
        due_on: "hoje",
        kind: "pagar",
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      name: "create_bill",
      args: { description: "carne GDA", amount: "160", due_on: "hoje", kind: "pagar" },
    });
  });

  it("accepts numeric amount and strips unknown keys", () => {
    const parsed = parseToolCallArguments("create_bill", {
      description: "x",
      amount: 75,
      extra: true,
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.args).toEqual({ description: "x", amount: 75 });
    }
  });

  it("returns readable errors for unknown tool, malformed JSON and invalid args", () => {
    const unknown = parseToolCallArguments("drop_database", "{}");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain("Ferramenta desconhecida");

    const malformed = parseToolCallArguments("create_bill", "{not json");
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error).toContain("JSON malformado");

    const invalid = parseToolCallArguments("create_bill", { amount: "160" });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error).toContain("description");
  });
});

describe("runAssistantAgent tool-calling loop", () => {
  const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({
    id,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  });

  it("executes multiple tool calls from one model turn and returns the final answer", async () => {
    const responses: AiChatResult[] = [
      {
        content: null,
        toolCalls: [
          toolCall("c1", "create_bill", {
            description: "carne GDA",
            amount: "160",
            due_on: "hj",
          }),
          toolCall("c2", "create_bill", {
            description: "Marmitas Tereza",
            amount: "75",
            due_on: "hj",
          }),
          toolCall("c3", "create_bill", {
            description: "salgados Maria",
            amount: "20",
            due_on: "hj",
          }),
          toolCall("c4", "create_bill", {
            description: "restante pix frango assado",
            amount: "15",
            due_on: "hj",
          }),
        ],
      },
      {
        content: "Registrei 4 contas a pagar para hoje, total R$ 270,00.",
        toolCalls: [],
      },
    ];

    const callModel = vi.fn(
      async (_messages: AiChatMessage[]) => responses.shift() ?? null,
    );
    const executeTool = vi.fn(async (name: string): Promise<AgentToolOutcome> => {
      return { ok: true, summary: `${name} ok`, data: { id: "x" } };
    });
    const parseArguments = vi.fn((name: string, raw: string) => {
      const parsed = parseToolCallArguments(name, raw);
      return parsed.ok
        ? { ok: true as const, args: parsed.args }
        : { ok: false as const, error: parsed.error };
    });

    const result = await runAssistantAgent({
      messages: [{ role: "user", content: "coloca ai pra pagar hj ..." }],
      tools: ASSISTANT_TOOL_SPECS,
      callModel,
      parseArguments,
      executeTool,
    });

    expect(result.failed).toBe(false);
    expect(result.answer).toBe("Registrei 4 contas a pagar para hoje, total R$ 270,00.");
    expect(executeTool).toHaveBeenCalledTimes(4);
    expect(result.actions).toHaveLength(4);
    expect(
      result.actions.every((action) => action.ok && action.tool === "create_bill"),
    ).toBe(true);
    expect(callModel).toHaveBeenCalledTimes(2);

    // The second model call must contain the assistant tool_calls plus one
    // tool message per call, in order.
    const secondCallMessages = callModel.mock.calls[1]?.[0] ?? [];
    const toolMessages = secondCallMessages.filter((message) => message.role === "tool");
    expect(
      toolMessages.map((message) => message.role === "tool" && message.tool_call_id),
    ).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("feeds argument parse errors back to the model instead of throwing", async () => {
    const responses: AiChatResult[] = [
      { content: null, toolCalls: [toolCall("bad", "create_bill", { amount: "160" })] },
      { content: "Preciso da descrição da conta.", toolCalls: [] },
    ];
    const callModel = vi.fn(async () => responses.shift() ?? null);
    const executeTool = vi.fn();

    const result = await runAssistantAgent({
      messages: [{ role: "user", content: "pagar 160" }],
      tools: ASSISTANT_TOOL_SPECS,
      callModel,
      parseArguments: (name, raw) => {
        const parsed = parseToolCallArguments(name, raw);
        return parsed.ok
          ? { ok: true, args: parsed.args }
          : { ok: false, error: parsed.error };
      },
      executeTool,
    });

    expect(executeTool).not.toHaveBeenCalled();
    expect(result.actions).toEqual([
      { tool: "create_bill", ok: false, summary: expect.stringContaining("description") },
    ]);
    expect(result.answer).toBe("Preciso da descrição da conta.");
  });

  it("returns failed=true and no answer when the provider fails", async () => {
    const result = await runAssistantAgent({
      messages: [{ role: "user", content: "saldo?" }],
      tools: ASSISTANT_TOOL_SPECS,
      callModel: async () => null,
      parseArguments: () => ({ ok: true, args: {} }),
      executeTool: async () => ({ ok: true, summary: "x" }),
    });
    expect(result).toMatchObject({ answer: null, failed: true, actions: [], steps: 1 });
  });

  it("keeps executed actions when the provider fails mid-loop", async () => {
    let calls = 0;
    const result = await runAssistantAgent({
      messages: [{ role: "user", content: "cria" }],
      tools: ASSISTANT_TOOL_SPECS,
      callModel: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            content: null,
            toolCalls: [
              toolCall("c1", "create_bill", { description: "x", amount: "10" }),
            ],
          };
        }
        return null;
      },
      parseArguments: (name, raw) => {
        const parsed = parseToolCallArguments(name, raw);
        return parsed.ok
          ? { ok: true, args: parsed.args }
          : { ok: false, error: parsed.error };
      },
      executeTool: async () => ({ ok: true, summary: "conta criada" }),
    });
    expect(result.answer).toBeNull();
    expect(result.failed).toBe(true);
    const actions: AssistantAction[] = result.actions;
    expect(actions).toEqual([{ tool: "create_bill", ok: true, summary: "conta criada" }]);
  });

  it("stops at maxSteps when the model keeps calling tools", async () => {
    const callModel = vi.fn(async (messages: AiChatMessage[]) => {
      const toolTurns = messages.filter((message) => message.role === "tool").length;
      return {
        content: null,
        toolCalls: [toolCall(`c${toolTurns + 1}`, "list_bills", {})],
      };
    });
    const result = await runAssistantAgent({
      messages: [{ role: "user", content: "loop" }],
      tools: ASSISTANT_TOOL_SPECS,
      maxSteps: 2,
      callModel,
      parseArguments: (name, raw) => {
        const parsed = parseToolCallArguments(name, raw);
        return parsed.ok
          ? { ok: true, args: parsed.args }
          : { ok: false, error: parsed.error };
      },
      executeTool: async () => ({ ok: true, summary: "ok" }),
    });
    expect(result.steps).toBe(2);
    expect(result.failed).toBe(true);
    expect(result.answer).toBeNull();
    expect(result.actions).toHaveLength(2);
  });
});
