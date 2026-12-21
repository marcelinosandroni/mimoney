import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { chatWithAi } = await import("@/lib/ai/provider");
const { ASSISTANT_TOOL_SPECS } = await import("@/features/assistant/domain/tools");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const config = {
  provider: "openai-compatible" as const,
  apiKey: "sk-test",
  baseUrl: "https://llm.example.com/v1",
  model: "m1",
};

describe("chatWithAi tool calling", () => {
  it("sends tools/tool_choice and returns parsed tool calls", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "create_bill",
                        arguments: '{"description":"carne GDA","amount":"160"}',
                      },
                    },
                    {
                      id: "call_2",
                      type: "function",
                      function: { name: "list_accounts", arguments: "" },
                    },
                    { type: "function", function: { name: "   " } },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatWithAi(config, [{ role: "user", content: "pagar 160" }], {
      tools: ASSISTANT_TOOL_SPECS,
      maxTokens: 1200,
    });

    expect(result).toEqual({
      content: null,
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: {
            name: "create_bill",
            arguments: '{"description":"carne GDA","amount":"160"}',
          },
        },
        {
          id: "call_2",
          type: "function",
          function: { name: "list_accounts", arguments: "" },
        },
      ],
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://llm.example.com/v1/chat/completions");
    const body = JSON.parse(String(init.body)) as {
      messages: unknown[];
      tools: unknown[];
      tool_choice: string;
      max_tokens: number;
    };
    expect(body.tools).toHaveLength(ASSISTANT_TOOL_SPECS.length);
    expect(body.tool_choice).toBe("auto");
    expect(body.max_tokens).toBe(1200);
    expect(body.messages).toEqual([{ role: "user", content: "pagar 160" }]);
  });

  it("omits tools when none are provided and parses plain text", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "Olá" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatWithAi(config, [{ role: "user", content: "oi" }]);
    expect(result).toEqual({ content: "Olá", toolCalls: [] });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
  });

  it("serializes object-style tool arguments to strings", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call_9",
                      type: "function",
                      function: {
                        name: "create_bill",
                        arguments: { description: "x", amount: 10 },
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await chatWithAi(config, [{ role: "user", content: "x" }], {
      tools: ASSISTANT_TOOL_SPECS,
    });
    expect(result?.toolCalls[0]?.function.arguments).toBe(
      '{"description":"x","amount":10}',
    );
  });

  it("returns null on HTTP failure or timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("boom", { status: 500 })),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await chatWithAi(config, [{ role: "user", content: "oi" }])).toBeNull();
    expect(consoleError).toHaveBeenCalledWith(
      "[assistant] AI provider returned HTTP 500",
    );
  });
});
