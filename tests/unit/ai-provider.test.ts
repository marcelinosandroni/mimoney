import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  completeWithAi,
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_DEFAULT_MODEL,
  resolveAiConfig,
  resolveEffectiveAiConfig,
  sessionIdForUser,
} = await import("@/lib/ai/provider");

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
    expect(resolveAiConfig({ OPENCODE_GO_API_KEY: "  " })).toBeNull();
    expect(resolveAiConfig({ AI_PROVIDER: "opencode-go" })).toBeNull();
  });

  it("uses generic OpenAI-compatible defaults with AI_API_KEY and respects overrides", () => {
    expect(resolveAiConfig({ AI_API_KEY: "sk-test" })).toEqual({
      provider: "openai-compatible",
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
      provider: "openai-compatible",
      apiKey: "sk-test",
      baseUrl: "https://llm.example.com/v1",
      model: "model-x",
    });
  });

  it("selects OpenCode Go automatically when OPENCODE_GO_API_KEY is set", () => {
    expect(resolveAiConfig({ OPENCODE_GO_API_KEY: "oc-test" })).toEqual({
      provider: "opencode-go",
      apiKey: "oc-test",
      baseUrl: OPENCODE_GO_BASE_URL,
      model: OPENCODE_GO_DEFAULT_MODEL,
      reasoningEffort: "low",
    });
    expect(OPENCODE_GO_BASE_URL).toBe("https://opencode.ai/zen/go/v1");
    expect(OPENCODE_GO_DEFAULT_MODEL).toBe("deepseek-v4.1-flash");
  });

  it("prefers OPENCODE_GO_API_KEY over a generic key, and accepts AI_PROVIDER=opencode-go + AI_API_KEY", () => {
    const both = resolveAiConfig({
      OPENCODE_GO_API_KEY: "oc-test",
      AI_API_KEY: "sk-test",
    });
    expect(both?.provider).toBe("opencode-go");
    expect(both?.apiKey).toBe("oc-test");

    const explicit = resolveAiConfig({
      AI_PROVIDER: "opencode-go",
      AI_API_KEY: "sk-test",
    });
    expect(explicit).toEqual({
      provider: "opencode-go",
      apiKey: "sk-test",
      baseUrl: OPENCODE_GO_BASE_URL,
      model: OPENCODE_GO_DEFAULT_MODEL,
      reasoningEffort: "low",
    });
  });

  it("honors OpenCode Go base URL, model and reasoning effort overrides", () => {
    expect(
      resolveAiConfig({
        OPENCODE_GO_API_KEY: "oc-test",
        OPENCODE_GO_BASE_URL: "https://gw.example.com/v1/",
        AI_MODEL: "deepseek-v4.1-flash",
        OPENCODE_GO_REASONING_EFFORT: "high",
      }),
    ).toEqual({
      provider: "opencode-go",
      apiKey: "oc-test",
      baseUrl: "https://gw.example.com/v1",
      model: "deepseek-v4.1-flash",
      reasoningEffort: "high",
    });

    const noEffort = resolveAiConfig({
      OPENCODE_GO_API_KEY: "oc-test",
      OPENCODE_GO_REASONING_EFFORT: "none",
    });
    expect(noEffort).not.toHaveProperty("reasoningEffort");
  });

  it("an explicit openai-compatible provider requires AI_API_KEY", () => {
    expect(
      resolveAiConfig({
        AI_PROVIDER: "openai-compatible",
        OPENCODE_GO_API_KEY: "oc-test",
      }),
    ).toBeNull();
  });
});

describe("per-user effective AI config", () => {
  it("uses env when the user has no settings", () => {
    const effective = resolveEffectiveAiConfig(null, {
      OPENCODE_GO_API_KEY: "oc-env",
    });
    expect(effective.source).toBe("env");
    expect(effective.config?.provider).toBe("opencode-go");
    expect(effective.config?.apiKey).toBe("oc-env");
  });

  it("user settings with a key win over env and fill provider defaults", () => {
    const effective = resolveEffectiveAiConfig(
      { provider: "opencode-go", model: null, baseUrl: null, apiKey: "oc-user" },
      { OPENCODE_GO_API_KEY: "oc-env" },
    );
    expect(effective.source).toBe("user");
    expect(effective.config).toEqual({
      provider: "opencode-go",
      apiKey: "oc-user",
      baseUrl: OPENCODE_GO_BASE_URL,
      model: OPENCODE_GO_DEFAULT_MODEL,
      reasoningEffort: "low",
    });
  });

  it("user openai-compatible settings use their own base URL and model", () => {
    const effective = resolveEffectiveAiConfig(
      {
        provider: "openai-compatible",
        model: "my-model",
        baseUrl: "https://llm.example.com/v1/",
        apiKey: "sk-user",
      },
      { OPENCODE_GO_API_KEY: "oc-env" },
    );
    expect(effective.source).toBe("user");
    expect(effective.config).toEqual({
      provider: "openai-compatible",
      apiKey: "sk-user",
      baseUrl: "https://llm.example.com/v1",
      model: "my-model",
    });
  });

  it("blank user key falls back to env, then rules", () => {
    const envFallback = resolveEffectiveAiConfig(
      { provider: "opencode-go", model: "m", baseUrl: null, apiKey: "   " },
      { AI_API_KEY: "sk-env" },
    );
    expect(envFallback.source).toBe("env");
    expect(envFallback.config?.provider).toBe("openai-compatible");

    const none = resolveEffectiveAiConfig(
      { provider: "opencode-go", model: null, baseUrl: null, apiKey: null },
      {},
    );
    expect(none).toEqual({ config: null, source: "none" });
  });
});

describe("sessionIdForUser", () => {
  it("is stable, opaque and prefixed for OpenCode Go affinity", () => {
    const userId = "11111111-1111-4111-8111-111111111111";
    const id = sessionIdForUser(userId);
    expect(id).toMatch(/^mimoney-[0-9a-f]{24}$/);
    expect(id).toBe(sessionIdForUser(userId));
    expect(id).not.toContain(userId);
    expect(sessionIdForUser("another-user")).not.toBe(id);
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
      {
        provider: "openai-compatible",
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        model: "m1",
      },
      [{ role: "user", content: "saldo?" }],
    );

    expect(result).toBe("Seu saldo é R$ 10,00.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-test");
    expect(headers["x-opencode-session"]).toBeUndefined();
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "m1",
      temperature: 0.2,
      messages: [{ role: "user", content: "saldo?" }],
    });
  });

  it("sends x-opencode-session, reasoning_effort and response_format for OpenCode Go", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"insights":[]}' } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await completeWithAi(
      {
        provider: "opencode-go",
        apiKey: "oc-test",
        baseUrl: "https://opencode.ai/zen/go/v1",
        model: "deepseek-v4.1-flash",
        reasoningEffort: "low",
      },
      [{ role: "user", content: "dados" }],
      { sessionId: "mimoney-abc123", maxTokens: 1400, json: true },
    );

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://opencode.ai/zen/go/v1/chat/completions");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-opencode-session"]).toBe("mimoney-abc123");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "deepseek-v4.1-flash",
      max_tokens: 1400,
      reasoning_effort: "low",
      response_format: { type: "json_object" },
    });
  });

  it("generates an opaque session id when OpenCode Go is called without one", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await completeWithAi(
      {
        provider: "opencode-go",
        apiKey: "oc-test",
        baseUrl: "https://opencode.ai/zen/go/v1",
        model: "m1",
      },
      [{ role: "user", content: "oi" }],
    );
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["x-opencode-session"]).toMatch(
      /^mimoney-[0-9a-f]{24}$/,
    );
  });

  it("strips inline reasoning tags and returns null for empty content", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [
                { message: { content: "<think>Pensando...</think>\nResposta final" } },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );
    expect(
      await completeWithAi(
        {
          provider: "opencode-go",
          apiKey: "oc-test",
          baseUrl: "https://opencode.ai/zen/go/v1",
          model: "m1",
        },
        [{ role: "user", content: "oi" }],
      ),
    ).toBe("Resposta final");

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    expect(
      await completeWithAi(
        {
          provider: "opencode-go",
          apiKey: "oc-test",
          baseUrl: "https://opencode.ai/zen/go/v1",
          model: "m1",
        },
        [{ role: "user", content: "oi" }],
      ),
    ).toBeNull();
  });

  it("returns null on HTTP error so callers fall back to rules", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 401 })),
    );
    const result = await completeWithAi(
      {
        provider: "openai-compatible",
        apiKey: "sk-bad",
        baseUrl: "https://api.example.com/v1",
        model: "m1",
      },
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
      {
        provider: "openai-compatible",
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        model: "m1",
      },
      [{ role: "user", content: "saldo?" }],
    );
    expect(result).toBeNull();
  });
});
