import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { completeWithAi, resolveAiConfig } = await import("@/lib/ai/provider");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AI provider config", () => {
  it("returns null without an API key (deterministic fallback path)", () => {
    expect(resolveAiConfig({})).toBeNull();
    expect(resolveAiConfig({ AI_API_KEY: "   " })).toBeNull();
    expect(
      resolveAiConfig({ AI_API_KEY: "", AI_PROVIDER_BASE_URL: "https://x.test" }),
    ).toBeNull();
  });

  it("uses defaults with a key and respects overrides", () => {
    expect(resolveAiConfig({ AI_API_KEY: "sk-test" })).toEqual({
      apiKey: "sk-test",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    });
    expect(
      resolveAiConfig({
        AI_API_KEY: "sk-test",
        AI_PROVIDER_BASE_URL: "https://llm.example.com/v1/",
        AI_MODEL: "model-x",
      }),
    ).toEqual({
      apiKey: "sk-test",
      baseUrl: "https://llm.example.com/v1",
      model: "model-x",
    });
  });
});

describe("completeWithAi", () => {
  it("posts OpenAI-compatible chat completions and returns the answer", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "  Seu saldo é R$ 10,00.  " } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await completeWithAi(
      { apiKey: "sk-test", baseUrl: "https://api.example.com/v1", model: "m1" },
      [{ role: "user", content: "saldo?" }],
    );

    expect(result).toBe("Seu saldo é R$ 10,00.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "m1",
      temperature: 0.2,
      messages: [{ role: "user", content: "saldo?" }],
    });
  });

  it("returns null on HTTP error so callers fall back to rules", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 401 })),
    );
    const result = await completeWithAi(
      { apiKey: "sk-bad", baseUrl: "https://api.example.com/v1", model: "m1" },
      [{ role: "user", content: "saldo?" }],
    );
    expect(result).toBeNull();
  });

  it("returns null when fetch throws (timeout/network)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    const result = await completeWithAi(
      { apiKey: "sk-test", baseUrl: "https://api.example.com/v1", model: "m1" },
      [{ role: "user", content: "saldo?" }],
    );
    expect(result).toBeNull();
  });
});
