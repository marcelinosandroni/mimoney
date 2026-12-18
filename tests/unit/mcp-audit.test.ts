import { describe, expect, it } from "vitest";
import {
  buildAuditRow,
  MAX_ARRAY_ITEMS,
  MAX_ERROR_LENGTH,
  MAX_STRING_LENGTH,
  OMITTED,
  REDACTED,
  sanitizeErrorText,
  sanitizeParams,
  scrubText,
  truncateString,
} from "@/lib/mcp/audit";

/**
 * TASK-3.5 — audit_log sanitizer.
 *
 * The row written for every MCP call must never carry a clear token, secret
 * or raw CSV: strings capped at 200 chars, credential-like keys redacted,
 * `csv_base64` / large `content` omitted, bearer and `mm_...` tokens scrubbed
 * even inside free text.
 */

describe("MCP audit sanitizer — strings", () => {
  it("truncates strings longer than 200 chars with an ellipsis marker", () => {
    const long = "a".repeat(500);
    const out = truncateString(long);
    expect(out).toHaveLength(MAX_STRING_LENGTH);
    expect(out.endsWith("...")).toBe(true);
    expect(truncateString("short")).toBe("short");
  });

  it("scrubs bearer and mm_ tokens inside free text before truncating", () => {
    const raw = `Authorization: Bearer abcdef123456.xyz and token mm_${"A".repeat(32)} tail`;
    const out = scrubText(raw);
    expect(out).not.toContain("abcdef123456");
    expect(out).not.toContain("mm_AAAA");
    expect(out).toContain(REDACTED);
    expect(out.length).toBeLessThanOrEqual(MAX_STRING_LENGTH);
  });

  it("sanitizeErrorText caps the error column at 500 chars and scrubs tokens", () => {
    const out = sanitizeErrorText(`Bearer ${"x".repeat(40)} ${"e".repeat(900)}`);
    expect(out).not.toBeNull();
    expect(out?.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
    expect(out).not.toContain("xxxxxxxx");
  });
});

describe("MCP audit sanitizer — params", () => {
  it("redacts credential-like keys recursively (token/secret/key/password)", () => {
    const out = sanitizeParams({
      date: "2026-12-18",
      token: "mm_clear_value",
      nested: {
        apiKey: "sk-live-123",
        clientSecret: "shhh",
        password: "hunter2",
        authorization: "Bearer abc.def",
        idempotency_key: "retry-42",
        list: [{ access_token: "abc" }, { ok: 1 }],
      },
    });
    expect(out.date).toBe("2026-12-18");
    expect(out.token).toBe(REDACTED);
    const nested = out.nested as Record<string, unknown>;
    expect(nested.apiKey).toBe(REDACTED);
    expect(nested.clientSecret).toBe(REDACTED);
    expect(nested.password).toBe(REDACTED);
    expect(nested.authorization).toBe(REDACTED);
    expect(nested.idempotency_key).toBe(REDACTED);
    expect(nested.list).toEqual([{ access_token: REDACTED }, { ok: 1 }]);
  });

  it("drops csv_base64 and omits large content, keeping small content", () => {
    const csv = Buffer.from("data,estabelecimento\n30/11,Cafe\n").toString("base64");
    const out = sanitizeParams({
      kind: "caixa",
      csv_base64: csv,
      content: "x".repeat(400),
      note: { content: "curto" },
    });
    expect(out.kind).toBe("caixa");
    expect(out.csv_base64).toBe(OMITTED);
    expect(out.content).toBe("[OMITTED 400 chars]");
    expect(out.note).toEqual({ content: "curto" });
    expect(JSON.stringify(out)).not.toContain(csv.slice(0, 16));
  });

  it("truncates nested strings to 200 chars and drops undefined values", () => {
    const out = sanitizeParams({
      q: "b".repeat(1000),
      empty: undefined,
      filters: { from: "2026-11-30", to: "2026-12-18" },
    });
    expect(out.q).toHaveLength(MAX_STRING_LENGTH);
    expect(out.empty).toBeUndefined();
    expect(out.filters).toEqual({ from: "2026-11-30", to: "2026-12-18" });
  });

  it("caps arrays at 20 items and protects against circular payloads", () => {
    const out = sanitizeParams({ items: Array.from({ length: 35 }, (_, i) => i) });
    const items = out.items as unknown[];
    expect(items).toHaveLength(MAX_ARRAY_ITEMS + 1);
    expect(items.at(-1)).toBe("[+15 more]");

    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;
    const safe = sanitizeParams(circular);
    expect(safe.name).toBe("loop");
    expect(JSON.stringify(safe)).toContain("TRUNCATED_DEPTH");
  });

  it("handles null/primitive params and strips non-JSON values safely", () => {
    expect(sanitizeParams(null)).toEqual({});
    expect(sanitizeParams(undefined)).toEqual({});
    expect(sanitizeParams("raw")).toEqual({ value: "raw" });
    expect(sanitizeParams({ fn: () => 1, n: Number.NaN })).toEqual({ fn: null, n: null });
  });
});

describe("MCP audit — buildAuditRow", () => {
  it("builds one snake_case audit_log row with sanitized params and error", () => {
    const row = buildAuditRow({
      ownerId: "33333333-3333-3333-3333-333333333331",
      tokenId: "44444444-4444-4444-4444-444444444444",
      tokenName: "hermes-dev",
      scope: "read",
      tool: "import_extrato",
      params: { csv_base64: "AAAA", apiKey: "sk-123", note: "z".repeat(300) },
      ok: false,
      error: `falhou: Bearer ${"q".repeat(50)} mm_${"B".repeat(24)}`,
      durationMs: 12.6,
    });
    expect(row.owner_id).toBe("33333333-3333-3333-3333-333333333331");
    expect(row.token_id).toBe("44444444-4444-4444-4444-444444444444");
    expect(row.token_name).toBe("hermes-dev");
    expect(row.scope).toBe("read");
    expect(row.tool).toBe("import_extrato");
    expect(row.ok).toBe(false);
    expect(row.duration_ms).toBe(13);
    expect(row.params.csv_base64).toBe(OMITTED);
    expect(row.params.apiKey).toBe(REDACTED);
    expect(String(row.params.note)).toHaveLength(MAX_STRING_LENGTH);
    expect(row.error).not.toContain("mm_BBBB");
    expect(row.error).not.toContain("qqqq");
  });

  it("nulls an invalid token id, clamps duration and nulls empty errors", () => {
    const row = buildAuditRow({
      ownerId: "owner-1",
      tokenId: "not-a-uuid",
      tool: "get_balance",
      params: {},
      ok: true,
      error: null,
      durationMs: -5,
    });
    expect(row.token_id).toBeNull();
    expect(row.duration_ms).toBe(0);
    expect(row.error).toBeNull();
    expect(row.token_name).toBeNull();
  });
});
