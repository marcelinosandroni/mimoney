import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildAuditRow,
  MAX_ARRAY_ITEMS,
  MAX_ERROR_LENGTH,
  MAX_RESULT_LENGTH,
  MAX_STRING_LENGTH,
  OMITTED,
  REDACTED,
  sanitizeErrorText,
  sanitizeParams,
  scrubText,
  summarizeResult,
  truncateString,
} from "@/lib/mcp/audit";
import {
  clearToolRegistry,
  findTool,
  registerTool,
  type ToolContext,
} from "@/lib/mcp/registry";

const recordToolCall = vi.hoisted(() => vi.fn(async (_entry: unknown) => {}));
vi.mock("@/lib/mcp/audit-sink", () => ({ recordToolCall }));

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
    expect(row.dry_run).toBe(false);
  });

  it("persists the dry_run flag from the dispatcher entry", () => {
    const row = buildAuditRow({
      ownerId: "33333333-3333-3333-3333-333333333331",
      tokenId: null,
      tool: "create_transaction",
      params: { idempotency_key: "k1", dry_run: true, amount_cents: 100 },
      result: { preview: true },
      ok: true,
      error: null,
      dryRun: true,
      durationMs: 3,
    });
    expect(row.dry_run).toBe(true);
    expect(row.ok).toBe(true);
    expect(row.result_summary.preview).toBe(true);
  });

  it("sanitizes idempotency_key into its dedicated column (scrub + 128 cap)", () => {
    const row = buildAuditRow({
      ownerId: "33333333-3333-3333-3333-333333333331",
      tokenId: null,
      tool: "create_transaction",
      params: { idempotency_key: "k-1" },
      ok: true,
      error: null,
      idempotencyKey: `retry-1 mm_ABCDEFGHIJKLMNOPQRSTBearer xyz ${"z".repeat(200)}`,
      durationMs: 1,
    });
    expect(row.idempotency_key).toContain("retry-1");
    expect(row.idempotency_key).not.toContain("mm_ABCDEFGHIJKLMNOP");
    expect(row.idempotency_key).not.toContain("Bearer xyz");
    expect(row.idempotency_key?.length).toBeLessThanOrEqual(128);
    // Dedicated column holds the key even though params_summary redacts `*key*`.
    expect(
      buildAuditRow({
        ownerId: row.owner_id,
        tokenId: null,
        tool: "x",
        params: {},
        ok: true,
        durationMs: 0,
      }).idempotency_key,
    ).toBeNull();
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

describe("MCP audit — result_summary", () => {
  it("keeps a small sanitized result as-is and drops secrets/CSV", () => {
    const out = summarizeResult({
      availableCents: 189_256,
      availableBrl: "R$ 1.892,56",
      token: "mm_clear_value",
      csv_base64: "ZGF0YQ==",
    });
    expect(out.availableCents).toBe(189_256);
    expect(out.availableBrl).toBe("R$ 1.892,56");
    expect(out.token).toBe(REDACTED);
    expect(out.csv_base64).toBe(OMITTED);
  });

  it("reduces an oversized payload to its shape (no raw rows)", () => {
    const out = summarizeResult({
      count: 50,
      items: Array.from({ length: 50 }, (_, i) => ({
        id: `tx-${i}`,
        description: `mercado central ${"x".repeat(300)}`,
      })),
      totalCents: 123_456,
    });
    expect(String(out._truncated)).toContain("OMITTED");
    expect(out.items).toMatch(/^\[OMITTED \d+ items\]$/);
    expect(out.count).toBe(50);
    expect(out.totalCents).toBe(123_456);
    expect(JSON.stringify(out).length).toBeLessThan(MAX_RESULT_LENGTH);
    expect(JSON.stringify(out)).not.toContain("xxxx");
  });

  it("handles empty, primitive and error-less results", () => {
    expect(summarizeResult(null)).toEqual({});
    expect(summarizeResult(undefined)).toEqual({});
    expect(summarizeResult("raw")).toEqual({ value: "raw" });
    expect(summarizeResult([1, 2, 3])).toEqual({ value: [1, 2, 3] });
  });

  it("buildAuditRow carries result_summary (and {} when the call failed)", () => {
    const ok = buildAuditRow({
      ownerId: "33333333-3333-3333-3333-333333333331",
      tokenId: null,
      tool: "get_balance",
      params: { date: "2026-12-18" },
      result: { asOf: "2026-12-18", availableCents: 189_256, csv_base64: "AAAA" },
      ok: true,
      error: null,
      durationMs: 5,
    });
    expect(ok.result_summary.asOf).toBe("2026-12-18");
    expect(ok.result_summary.availableCents).toBe(189_256);
    expect(ok.result_summary.csv_base64).toBe(OMITTED);

    const failed = buildAuditRow({
      ownerId: "33333333-3333-3333-3333-333333333331",
      tokenId: null,
      tool: "get_balance",
      params: {},
      result: null,
      ok: false,
      error: "get_balance falhou: boom",
      durationMs: 5,
    });
    expect(failed.result_summary).toEqual({});
    expect(failed.error).toBe("get_balance falhou: boom");
  });
});

describe("MCP audit — dispatcher wrapper", () => {
  const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const;
  const saved: Record<string, string | undefined> = {};
  const CONTEXT: ToolContext = {
    tokenId: "44444444-4444-4444-4444-444444444444",
    ownerId: "33333333-3333-3333-3333-333333333331",
    tokenName: "dev-verify",
    scope: "read",
  };

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      process.env[key] =
        key === "NEXT_PUBLIC_SUPABASE_URL" ? "https://x.supabase.co" : "test-key";
    }
    recordToolCall.mockClear();
    clearToolRegistry();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    clearToolRegistry();
  });

  it("writes ONE audit row per successful call with sanitized params + result", async () => {
    registerTool({
      name: "probe_tool",
      description: "probe",
      scope: "read",
      inputSchema: { type: "object", properties: {} },
      handler: async () => ({
        content: [{ type: "text", text: JSON.stringify({ availableCents: 189_256 }) }],
        structuredContent: {
          availableCents: 189_256,
          csv_base64: "cmF3IGNzdg==",
          token: "mm_secret_secret_secret_secret_0000",
          items: Array.from({ length: 30 }, (_, i) => ({
            id: i,
            description: `linha ${"q".repeat(300)}`,
          })),
        },
      }),
    });

    const tool = findTool("probe_tool");
    expect(tool).toBeDefined();
    await tool?.handler({ date: "2026-12-18", note: "n".repeat(400) }, CONTEXT);

    expect(recordToolCall).toHaveBeenCalledTimes(1);
    const entry = recordToolCall.mock.calls[0]?.[0] as Parameters<
      typeof buildAuditRow
    >[0];
    expect(entry.tool).toBe("probe_tool");
    expect(entry.ok).toBe(true);
    expect(entry.error).toBeNull();

    const row = buildAuditRow(entry);
    expect(row.token_id).toBe(CONTEXT.tokenId);
    expect(row.token_name).toBe("dev-verify");
    expect(row.params.date).toBe("2026-12-18");
    expect(String(row.params.note)).toHaveLength(MAX_STRING_LENGTH);
    expect(row.result_summary.availableCents).toBe(189_256);
    expect(row.result_summary.csv_base64).toBe(OMITTED);
    expect(row.result_summary.token).toBe(REDACTED);
    expect(row.result_summary.items).toMatch(/^\[OMITTED \d+ items\]$/);
    expect(JSON.stringify(row)).not.toContain("mm_secret");
    expect(JSON.stringify(row)).not.toContain("cmF3IGNzdg");
    expect(JSON.stringify(row)).not.toContain("qqqq");
  });

  it("records a tool-level failure with ok=false and the error text", async () => {
    registerTool({
      name: "probe_fail",
      description: "probe",
      scope: "read",
      inputSchema: { type: "object", properties: {} },
      handler: async () => ({
        isError: true,
        content: [{ type: "text", text: "falhou: Bearer aaa.bbb.ccc" }],
      }),
    });

    await findTool("probe_fail")?.handler({}, CONTEXT);

    expect(recordToolCall).toHaveBeenCalledTimes(1);
    const entry = recordToolCall.mock.calls[0]?.[0] as Parameters<
      typeof buildAuditRow
    >[0];
    expect(entry.ok).toBe(false);
    expect(entry.error).toContain("falhou");
    expect(entry.result).toBeNull();
    const row = buildAuditRow(entry);
    expect(row.result_summary).toEqual({});
    expect(row.error).toContain(`Bearer ${REDACTED}`);
  });

  it("records a thrown handler error too and rethrows", async () => {
    registerTool({
      name: "probe_throw",
      description: "probe",
      scope: "read",
      inputSchema: { type: "object", properties: {} },
      handler: async () => {
        throw new Error("boom");
      },
    });

    await expect(findTool("probe_throw")?.handler({}, CONTEXT)).rejects.toThrow("boom");
    expect(recordToolCall).toHaveBeenCalledTimes(1);
    const entry = recordToolCall.mock.calls[0]?.[0] as Parameters<
      typeof buildAuditRow
    >[0];
    expect(entry.ok).toBe(false);
    expect(entry.error).toBe("boom");
  });
});
