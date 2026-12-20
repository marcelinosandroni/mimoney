import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/server/env.schema";

const base = {
  NODE_ENV: "test",
  NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklm.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb-anon-key-0123456789abcdef",
  SUPABASE_SERVICE_ROLE_KEY: "sb-service-role-key-0123456789abcdef",
};

describe("env schema — assistant AI provider (OpenCode Go)", () => {
  it("accepts the OpenCode Go env vars", () => {
    const parsed = parseEnv({
      ...base,
      AI_PROVIDER: "opencode-go",
      OPENCODE_GO_API_KEY: "oc-test-12345678",
      OPENCODE_GO_BASE_URL: "https://opencode.ai/zen/go/v1",
      OPENCODE_GO_REASONING_EFFORT: "low",
      AI_MODEL: "deepseek-v4.1-flash",
    });
    expect(parsed.AI_PROVIDER).toBe("opencode-go");
    expect(parsed.OPENCODE_GO_API_KEY).toBe("oc-test-12345678");
    expect(parsed.OPENCODE_GO_BASE_URL).toBe("https://opencode.ai/zen/go/v1");
    expect(parsed.OPENCODE_GO_REASONING_EFFORT).toBe("low");
    expect(parsed.AI_MODEL).toBe("deepseek-v4.1-flash");
  });

  it("treats empty AI vars as undefined (optional)", () => {
    const parsed = parseEnv({
      ...base,
      AI_PROVIDER: "  ",
      AI_API_KEY: "",
      OPENCODE_GO_API_KEY: "   ",
      OPENCODE_GO_BASE_URL: "",
      OPENCODE_GO_REASONING_EFFORT: "",
    });
    expect(parsed.AI_PROVIDER).toBeUndefined();
    expect(parsed.AI_API_KEY).toBeUndefined();
    expect(parsed.OPENCODE_GO_API_KEY).toBeUndefined();
    expect(parsed.OPENCODE_GO_BASE_URL).toBeUndefined();
    expect(parsed.OPENCODE_GO_REASONING_EFFORT).toBeUndefined();
  });

  it("rejects malformed values naming only the variable, never its value", () => {
    let message = "";
    try {
      parseEnv({ ...base, AI_PROVIDER: "some-invalid-provider-value" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("AI_PROVIDER");
    expect(message).not.toContain("some-invalid-provider-value");

    expect(() => parseEnv({ ...base, OPENCODE_GO_BASE_URL: "not-a-url" })).toThrowError(
      /OPENCODE_GO_BASE_URL/,
    );
    expect(() =>
      parseEnv({ ...base, OPENCODE_GO_REASONING_EFFORT: "turbo" }),
    ).toThrowError(/OPENCODE_GO_REASONING_EFFORT/);
  });
});
