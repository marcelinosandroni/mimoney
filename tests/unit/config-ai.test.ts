import { describe, expect, it } from "vitest";
import { parseAiSettingsForm, resolveConfigFlash } from "@/app/config/_lib/schema";

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe("/config#ia AI settings form parsing", () => {
  it("parses OpenCode Go settings, trimming fields and stripping trailing slash", () => {
    const parsed = parseAiSettingsForm(
      formData({
        provider: "opencode-go",
        model: "  deepseek-v4.1-flash  ",
        base_url: "  https://opencode.ai/zen/go/v1/  ",
        api_key: "  oc-test-12345678  ",
      }),
    );
    expect(parsed).toEqual({
      success: true,
      data: {
        provider: "opencode-go",
        model: "deepseek-v4.1-flash",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiKey: "oc-test-12345678",
      },
    });
  });

  it("allows blank model/base URL and a blank key (keep stored key)", () => {
    const parsed = parseAiSettingsForm(
      formData({
        provider: "openai-compatible",
        model: "   ",
        base_url: "",
        api_key: "   ",
      }),
    );
    expect(parsed).toEqual({
      success: true,
      data: {
        provider: "openai-compatible",
        model: null,
        baseUrl: null,
        apiKey: null,
      },
    });
  });

  it("rejects an unknown provider", () => {
    const parsed = parseAiSettingsForm(
      formData({ provider: "skynet", api_key: "oc-test-12345678" }),
    );
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.fieldErrors).toHaveProperty("provider");
  });

  it("rejects malformed URLs, overlong models and bad keys", () => {
    const badUrl = parseAiSettingsForm(
      formData({
        provider: "opencode-go",
        base_url: "ftp://example.com/v1",
        api_key: "oc-test-12345678",
      }),
    );
    expect(badUrl.success).toBe(false);
    if (!badUrl.success) expect(badUrl.fieldErrors).toHaveProperty("base_url");

    const longModel = parseAiSettingsForm(
      formData({
        provider: "opencode-go",
        model: "m".repeat(121),
        api_key: "oc-test-12345678",
      }),
    );
    expect(longModel.success).toBe(false);
    if (!longModel.success) expect(longModel.fieldErrors).toHaveProperty("model");

    const shortKey = parseAiSettingsForm(
      formData({ provider: "opencode-go", api_key: "1234567" }),
    );
    expect(shortKey.success).toBe(false);
    if (!shortKey.success) expect(shortKey.fieldErrors).toHaveProperty("api_key");

    const spacedKey = parseAiSettingsForm(
      formData({ provider: "opencode-go", api_key: "oc test 12345678" }),
    );
    expect(spacedKey.success).toBe(false);
    if (!spacedKey.success) expect(spacedKey.fieldErrors).toHaveProperty("api_key");
  });

  it("resolves the AI flash codes", () => {
    expect(resolveConfigFlash("ai-atualizada", undefined)?.tone).toBe("ok");
    expect(resolveConfigFlash("ai-removida", undefined)?.tone).toBe("ok");
    expect(resolveConfigFlash(undefined, "ai-chave-obrigatoria")?.tone).toBe("error");
    expect(resolveConfigFlash(undefined, "ai-invalida")?.tone).toBe("error");
    expect(resolveConfigFlash(undefined, "ai-erro")?.tone).toBe("error");
  });
});
