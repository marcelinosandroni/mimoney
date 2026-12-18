import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  canonicalJson,
  createMemoryIdempotencyStore,
  extractWriteEnvelope,
  hashPayload,
  IDEMPOTENCY_CONFLICT_ERROR_CODE,
  IDEMPOTENCY_KEY_MAX,
  IDEMPOTENCY_KEY_MIN,
  type IdempotencyStore,
  INVALID_ENVELOPE_ERROR_CODE,
} from "@/lib/mcp/idempotency";
import {
  clearToolRegistry,
  findTool,
  listToolsForScope,
  registerTool,
  type ToolContext,
} from "@/lib/mcp/registry";
import { SCOPE_FORBIDDEN_ERROR_CODE } from "@/lib/mcp/scopes";
import { createMcpServer } from "@/lib/mcp/server";
import {
  buildWriteTool,
  findWriteEnvelopeErrors,
  findWriteIdempotencyConflict,
  forbiddenResult,
} from "@/lib/mcp/write";

/**
 * TASK-4.1 — MCP write infra.
 *
 * Proves the write contract of plan §6.2 at the wrapper and HTTP layer:
 *   - `idempotency_key` mandatory; `dry_run` boolean; unknown keys rejected
 *   - retry with same key + same payload replays the stored result, body runs
 *     once, one row in the store (no duplicate write)
 *   - same key + different payload -> 409 conflict (tool result + HTTP 409)
 *   - read token -> 403 (wrapper, SDK dispatcher and HTTP)
 *   - dry_run: body sees dryRun=true, preview returned, store untouched (0 rows)
 *   - failed tool result releases the claim so a retry executes again
 *   - canonical hash ignores key order; envelope keys excluded from hash
 */

const OWNER = "33333333-3333-3333-3333-333333333331";
const TOKEN = "44444444-4444-4444-4444-444444444444";

beforeEach(() => {
  clearToolRegistry();
});

const WRITE_CONTEXT: ToolContext = {
  tokenId: TOKEN,
  ownerId: OWNER,
  scope: "write",
};
const READ_CONTEXT: ToolContext = {
  tokenId: TOKEN,
  ownerId: OWNER,
  scope: "read",
};

function ok(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function textOf(result: CallToolResult): string {
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

const ChargeInput = z
  .object({
    amount_cents: z.number().int().positive(),
    description: z.string().min(1),
  })
  .strict();

type ChargeArgs = { amount_cents: number; description: string };
type ChargeBody = (
  args: ChargeArgs,
  context: import("@/lib/mcp/write").WriteBodyContext,
) => Promise<CallToolResult>;
type ChargeMock = ReturnType<typeof vi.fn<ChargeBody>>;

function makeTool(store: IdempotencyStore, body?: ChargeMock) {
  const mock: ChargeMock =
    body ??
    vi.fn<ChargeBody>(async (args: ChargeArgs) =>
      ok({
        created: true,
        amountCents: args.amount_cents,
        description: args.description,
        id: "tx-1",
      }),
    );
  const tool = buildWriteTool({
    name: "probe_charge",
    description: "probe write tool",
    schema: ChargeInput,
    store,
    body: mock,
  });
  return { tool, body: mock };
}

describe("write envelope + canonical hash", () => {
  it("requires an idempotency_key of 8..128 chars and boolean dry_run", () => {
    expect(IDEMPOTENCY_KEY_MIN).toBe(8);
    expect(IDEMPOTENCY_KEY_MAX).toBe(128);
    const missing = extractWriteEnvelope({});
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain("8 a 128");
    expect(extractWriteEnvelope({ idempotency_key: "" }).ok).toBe(false);
    expect(extractWriteEnvelope({ idempotency_key: "   " }).ok).toBe(false);
    expect(extractWriteEnvelope({ idempotency_key: 42 }).ok).toBe(false);
    // min/max boundaries: 7 fails, 8 passes, 128 passes, 129 fails.
    expect(extractWriteEnvelope({ idempotency_key: "x".repeat(7) }).ok).toBe(false);
    expect(extractWriteEnvelope({ idempotency_key: "x".repeat(8) }).ok).toBe(true);
    expect(extractWriteEnvelope({ idempotency_key: "x".repeat(128) }).ok).toBe(true);
    expect(extractWriteEnvelope({ idempotency_key: "x".repeat(129) }).ok).toBe(false);
    expect(
      extractWriteEnvelope({ idempotency_key: "idem-key-ok", dry_run: "yes" }).ok,
    ).toBe(false);
    expect(
      extractWriteEnvelope({
        idempotency_key: "x".repeat(IDEMPOTENCY_KEY_MAX + 1),
      }).ok,
    ).toBe(false);

    const parsed = extractWriteEnvelope({
      idempotency_key: "  chave-0001  ",
      dry_run: true,
      amount_cents: 100,
    });
    expect(parsed).toEqual({
      ok: true,
      key: "chave-0001",
      dryRun: true,
      args: { amount_cents: 100 },
    });
  });

  it("hashes parsed domain args deterministically, ignoring key order and envelope", () => {
    const a = extractWriteEnvelope({
      idempotency_key: "idem-key-0001",
      amount_cents: 100,
      description: "cafe",
      nested: { b: 2, a: 1 },
    });
    const b = extractWriteEnvelope({
      idempotency_key: "idem-key-0002",
      dry_run: false,
      nested: { a: 1, b: 2 },
      description: "cafe",
      amount_cents: 100,
    });
    if (!a.ok || !b.ok) throw new Error("envelope parse failed");
    expect(canonicalJson(a.args)).toBe(
      '{"amount_cents":100,"description":"cafe","nested":{"a":1,"b":2}}',
    );
    expect(hashPayload(a.args)).toBe(hashPayload(b.args));
    expect(hashPayload(a.args)).toHaveLength(64);
    expect(hashPayload({ amount_cents: 101, description: "cafe" })).not.toBe(
      hashPayload(a.args),
    );
  });
});

describe("buildWriteTool — validation and scope", () => {
  it("rejects missing/blank idempotency_key without calling the body", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    registerTool(tool);
    const handler = findTool("probe_charge")?.handler;

    const missing = await handler?.(
      { amount_cents: 100, description: "cafe" },
      WRITE_CONTEXT,
    );
    expect(missing?.isError).toBe(true);
    expect(textOf(missing as CallToolResult)).toContain("idempotency_key obrigatório");

    const blank = await handler?.(
      { idempotency_key: "   ", amount_cents: 100, description: "cafe" },
      WRITE_CONTEXT,
    );
    expect(blank?.isError).toBe(true);

    const tooShort = await handler?.(
      { idempotency_key: "short", amount_cents: 100, description: "cafe" },
      WRITE_CONTEXT,
    );
    expect(tooShort?.isError).toBe(true);
    expect(textOf(tooShort as CallToolResult)).toContain("8 e 128");
    expect(body).not.toHaveBeenCalled();
    expect(store.rows()).toHaveLength(0);
  });

  it("validates domain args with zod and rejects unknown keys", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    registerTool(tool);
    const handler = findTool("probe_charge")?.handler;

    const invalid = await handler?.(
      { idempotency_key: "idem-key-0001", amount_cents: 10.5, description: "cafe" },
      WRITE_CONTEXT,
    );
    expect(invalid?.isError).toBe(true);
    expect(textOf(invalid as CallToolResult)).toContain("amount_cents");

    const unknown = await handler?.(
      {
        idempotency_key: "idem-key-0001",
        amount_cents: 100,
        description: "cafe",
        extra: true,
      },
      WRITE_CONTEXT,
    );
    expect(unknown?.isError).toBe(true);
    expect(body).not.toHaveBeenCalled();
  });

  it("read token calling a write tool gets 403 at the wrapper and the SDK dispatcher", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    registerTool(tool);
    expect(tool.scope).toBe("write");
    expect(listToolsForScope("read").some((t) => t.name === "probe_charge")).toBe(false);
    expect(listToolsForScope("write").some((t) => t.name === "probe_charge")).toBe(true);

    const direct = await findTool("probe_charge")?.handler(
      { idempotency_key: "idem-key-0001", amount_cents: 100, description: "cafe" },
      READ_CONTEXT,
    );
    expect(direct?.isError).toBe(true);
    expect(textOf(direct as CallToolResult)).toContain("403 Forbidden");
    expect(body).not.toHaveBeenCalled();
    expect(store.rows()).toHaveLength(0);

    const server = createMcpServer(READ_CONTEXT);
    const request = {
      method: "tools/call",
      params: {
        name: "probe_charge",
        arguments: {
          idempotency_key: "idem-key-0001",
          amount_cents: 100,
          description: "cafe",
        },
      },
    };
    const handlerEntry = (
      server as unknown as {
        _requestHandlers: Map<string, (req: unknown) => Promise<unknown>>;
      }
    )._requestHandlers.get("tools/call");
    expect(handlerEntry).toBeTypeOf("function");
    await expect(
      handlerEntry?.({ ...request, jsonrpc: "2.0", id: 1 }),
    ).rejects.toMatchObject({
      code: SCOPE_FORBIDDEN_ERROR_CODE,
    });
    expect(body).not.toHaveBeenCalled();
  });

  it("forbiddenResult names the tool and 403", () => {
    expect(textOf(forbiddenResult("x", "read"))).toContain("403 Forbidden");
  });
});

describe("buildWriteTool — idempotency", () => {
  it("retry with the same key + same payload replays the stored result and runs the body once", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    registerTool(tool);
    const handler = findTool("probe_charge")?.handler;
    const args = {
      idempotency_key: "idem-key-retry",
      amount_cents: 1500,
      description: "mercado",
    };

    const first = await handler?.(args, WRITE_CONTEXT);
    const second = await handler?.(args, WRITE_CONTEXT);
    // Same payload with different key order still replays (canonical hash).
    const third = await handler?.(
      { description: "mercado", idempotency_key: "idem-key-retry", amount_cents: 1500 },
      WRITE_CONTEXT,
    );

    expect(body).toHaveBeenCalledTimes(1);
    expect(first?.isError).toBeUndefined();
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(store.rows()).toHaveLength(1);
    expect(store.rows()[0]?.status).toBe("done");
    expect(textOf(second as CallToolResult)).toContain('"created":true');
  });

  it("same key with a different payload -> 409 conflict and body not re-run", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    registerTool(tool);
    const handler = findTool("probe_charge")?.handler;

    await handler?.(
      {
        idempotency_key: "idem-key-conflict",
        amount_cents: 1500,
        description: "mercado",
      },
      WRITE_CONTEXT,
    );
    const conflict = await handler?.(
      {
        idempotency_key: "idem-key-conflict",
        amount_cents: 1600,
        description: "mercado",
      },
      WRITE_CONTEXT,
    );
    expect(conflict?.isError).toBe(true);
    expect(textOf(conflict as CallToolResult)).toContain("409 Conflict");
    expect(textOf(conflict as CallToolResult)).toContain("payload diferente");
    expect(body).toHaveBeenCalledTimes(1);
    expect(store.rows()).toHaveLength(1);
  });

  it("stores a failed tool result nowhere and releases the claim so a retry runs", async () => {
    const store = createMemoryIdempotencyStore();
    let call = 0;
    const body = vi.fn(async (args: { amount_cents: number; description: string }) => {
      call += 1;
      if (call === 1) {
        return {
          isError: true,
          content: [{ type: "text", text: "saldo insuficiente" }],
        } satisfies CallToolResult;
      }
      return ok({ created: true, amountCents: args.amount_cents });
    });
    const { tool } = makeTool(store, body);
    registerTool(tool);
    const handler = findTool("probe_charge")?.handler;
    const args = {
      idempotency_key: "idem-key-fail",
      amount_cents: 1500,
      description: "mercado",
    };

    const failed = await handler?.(args, WRITE_CONTEXT);
    expect(failed?.isError).toBe(true);
    expect(store.rows()).toHaveLength(0);

    const retried = await handler?.(args, WRITE_CONTEXT);
    expect(retried?.isError).toBeUndefined();
    expect(body).toHaveBeenCalledTimes(2);
    expect(store.rows()).toHaveLength(1);
    expect(store.rows()[0]?.status).toBe("done");
  });

  it("a thrown body error releases the claim too", async () => {
    const store = createMemoryIdempotencyStore();
    const body = vi
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce(ok({ created: true }));
    const { tool } = makeTool(store, body);
    registerTool(tool);
    const handler = findTool("probe_charge")?.handler;
    const args = {
      idempotency_key: "idem-key-throw",
      amount_cents: 100,
      description: "x",
    };

    const failed = await handler?.(args, WRITE_CONTEXT);
    expect(failed?.isError).toBe(true);
    expect(textOf(failed as CallToolResult)).toContain("db down");
    expect(store.rows()).toHaveLength(0);

    const retried = await handler?.(args, WRITE_CONTEXT);
    expect(retried?.isError).toBeUndefined();
    expect(store.rows()).toHaveLength(1);
  });

  it("same key still pending -> 409 conflict (no duplicate execution)", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    const args = {
      idempotency_key: "idem-key-pending",
      amount_cents: 1500,
      description: "mercado",
    };
    const hash = hashPayload({ amount_cents: 1500, description: "mercado" });
    await store.claim({
      ownerId: OWNER,
      tokenId: TOKEN,
      tool: "probe_charge",
      idempotencyKey: "idem-key-pending",
      requestHash: hash,
    });
    registerTool(tool);

    const pending = await findTool("probe_charge")?.handler(args, WRITE_CONTEXT);
    expect(pending?.isError).toBe(true);
    expect(textOf(pending as CallToolResult)).toContain("409 Conflict");
    expect(textOf(pending as CallToolResult)).toContain("em execução");
    expect(body).not.toHaveBeenCalled();
  });
});

describe("buildWriteTool — dry_run", () => {
  it("returns the preview and touches NOTHING in the idempotency store (0 rows)", async () => {
    const store = createMemoryIdempotencyStore();
    const claimSpy = vi.spyOn(store, "claim");
    const completeSpy = vi.spyOn(store, "complete");
    const { tool, body } = makeTool(store);
    registerTool(tool);
    const handler = findTool("probe_charge")?.handler;

    const preview = await handler?.(
      {
        idempotency_key: "idem-key-dry",
        dry_run: true,
        amount_cents: 1500,
        description: "mercado",
      },
      WRITE_CONTEXT,
    );
    expect(preview?.isError).toBeUndefined();
    expect(textOf(preview as CallToolResult)).toContain('"created":true');
    expect(body).toHaveBeenCalledTimes(1);
    expect(body.mock.calls[0]?.[1]).toMatchObject({ dryRun: true });
    expect(claimSpy).not.toHaveBeenCalled();
    expect(completeSpy).not.toHaveBeenCalled();
    expect(store.rows()).toHaveLength(0);

    // Dry run with an existing key does not replay or conflict either: it is
    // always a fresh preview and still persists nothing.
    await handler?.(
      { idempotency_key: "idem-key-real", amount_cents: 1500, description: "mercado" },
      WRITE_CONTEXT,
    );
    expect(store.rows()).toHaveLength(1);
    const dryDifferent = await handler?.(
      {
        idempotency_key: "idem-key-real",
        dry_run: true,
        amount_cents: 9999,
        description: "outro",
      },
      WRITE_CONTEXT,
    );
    expect(dryDifferent?.isError).toBeUndefined();
    expect(body).toHaveBeenCalledTimes(3);
    expect(body.mock.calls[2]?.[1]).toMatchObject({ dryRun: true });
    expect(store.rows()).toHaveLength(1);
    expect(store.rows()[0]?.requestHash).toBe(
      hashPayload({ amount_cents: 1500, description: "mercado" }),
    );
  });
});

describe("write preflight — envelope validation (HTTP 400)", () => {
  it("flags missing/short/non-boolean envelopes for write tools only", () => {
    const store = createMemoryIdempotencyStore();
    const { tool } = makeTool(store);
    registerTool(tool);
    const call = (name: string, args: Record<string, unknown>, id = 1) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const token = { ownerId: OWNER, scope: "write" as const };

    const missing = findWriteEnvelopeErrors(
      call("probe_charge", { amount_cents: 1 }),
      token,
    );
    expect(missing).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: { code: INVALID_ENVELOPE_ERROR_CODE },
    });

    const short = findWriteEnvelopeErrors(
      call("probe_charge", { idempotency_key: "1234567", amount_cents: 1 }),
      token,
    );
    expect(short).toMatchObject({ error: { code: -32602 } });

    expect(
      findWriteEnvelopeErrors(
        call("probe_charge", {
          idempotency_key: "idem-key-0001",
          dry_run: "yes",
          amount_cents: 1,
        }),
        token,
      ),
    ).toMatchObject({ error: { code: -32602 } });

    // Valid envelope, read tool and read token are not flagged here.
    expect(
      findWriteEnvelopeErrors(
        call("probe_charge", { idempotency_key: "idem-key-0001", amount_cents: 1 }),
        token,
      ),
    ).toBeNull();
    expect(findWriteEnvelopeErrors(call("get_balance", {}), token)).toBeNull();
    expect(
      findWriteEnvelopeErrors(call("probe_charge", { amount_cents: 1 }), {
        ownerId: OWNER,
        scope: "read",
      }),
    ).toBeNull();

    const batch = findWriteEnvelopeErrors(
      [
        call("probe_charge", { amount_cents: 1 }, 7),
        call("probe_charge", { idempotency_key: "idem-key-0001", amount_cents: 1 }, 8),
      ],
      token,
    );
    expect(Array.isArray(batch)).toBe(true);
    expect((batch as Array<{ id: number }>).map((item) => item.id)).toEqual([7]);
  });
});

describe("write preflight — HTTP 409 conflict detection", () => {
  const body = (name: string, args: Record<string, unknown>, id: unknown = 1) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });

  it("returns a JSON-RPC conflict for a different payload and null for a matching replay", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool } = makeTool(store);
    registerTool(tool);
    const original = { amount_cents: 1500, description: "mercado" };
    const hash = hashPayload(original);
    await store.claim({
      ownerId: OWNER,
      tokenId: TOKEN,
      tool: "probe_charge",
      idempotencyKey: "idem-key-0001",
      requestHash: hash,
    });
    await store.complete("mem-1", ok({ created: true }));

    const lookup = (ownerId: string, toolName: string, key: string) =>
      store.find(ownerId, toolName, key);

    const conflict = await findWriteIdempotencyConflict(
      body("probe_charge", {
        idempotency_key: "idem-key-0001",
        amount_cents: 1600,
        description: "mercado",
      }),
      { ownerId: OWNER, scope: "write" },
      lookup,
    );
    expect(conflict).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: { code: IDEMPOTENCY_CONFLICT_ERROR_CODE },
    });
    expect(String((conflict as { error: { message: string } }).error.message)).toContain(
      "409",
    );

    expect(
      await findWriteIdempotencyConflict(
        body("probe_charge", { idempotency_key: "idem-key-0001", ...original }),
        { ownerId: OWNER, scope: "write" },
        lookup,
      ),
    ).toBeNull();

    // dry_run, missing envelope, read tools and read tokens never conflict.
    expect(
      await findWriteIdempotencyConflict(
        body("probe_charge", {
          idempotency_key: "idem-key-0001",
          dry_run: true,
          amount_cents: 1600,
          description: "mercado",
        }),
        { ownerId: OWNER, scope: "write" },
        lookup,
      ),
    ).toBeNull();
    expect(
      await findWriteIdempotencyConflict(
        body("probe_charge", { amount_cents: 1600, description: "mercado" }),
        { ownerId: OWNER, scope: "write" },
        lookup,
      ),
    ).toBeNull();
    expect(
      await findWriteIdempotencyConflict(
        body("get_balance", { date: "2026-12-18" }),
        { ownerId: OWNER, scope: "write" },
        lookup,
      ),
    ).toBeNull();
    expect(
      await findWriteIdempotencyConflict(
        body("probe_charge", {
          idempotency_key: "idem-key-0001",
          amount_cents: 1600,
          description: "mercado",
        }),
        { ownerId: OWNER, scope: "read" },
        lookup,
      ),
    ).toBeNull();
  });

  it("batches conflict errors for a JSON-RPC array body", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool } = makeTool(store);
    registerTool(tool);
    await store.claim({
      ownerId: OWNER,
      tokenId: TOKEN,
      tool: "probe_charge",
      idempotencyKey: "idem-key-0001",
      requestHash: hashPayload({ amount_cents: 1500, description: "mercado" }),
    });
    const conflict = await findWriteIdempotencyConflict(
      [
        body(
          "probe_charge",
          { idempotency_key: "idem-key-0001", amount_cents: 1, description: "x" },
          7,
        ),
        body(
          "probe_charge",
          { idempotency_key: "idem-key-0002", amount_cents: 1, description: "x" },
          8,
        ),
      ],
      { ownerId: OWNER, scope: "write" },
      (ownerId, toolName, key) => store.find(ownerId, toolName, key),
    );
    expect(Array.isArray(conflict)).toBe(true);
    expect((conflict as unknown[]).length).toBe(1);
    expect((conflict as Array<{ id: number }>)[0]?.id).toBe(7);
  });
});

// ------------------------------------------------------------------ HTTP layer

const authenticateBearer = vi.hoisted(() => vi.fn());
const storeHolder = vi.hoisted(() => ({
  store: null as IdempotencyStore | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/mcp/auth", () => ({ authenticateBearer }));
vi.mock("@/lib/mcp/idempotency-sink", () => ({
  getSupabaseIdempotencyStore: () => storeHolder.store,
}));

describe("handleMcpRequest — write scope 403, envelope 400 and HTTP 409", () => {
  const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    clearToolRegistry();
    authenticateBearer.mockReset();
    storeHolder.store = createMemoryIdempotencyStore();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    clearToolRegistry();
  });

  async function handle(request: Request): Promise<Response> {
    const { handleMcpRequest } = await import("@/lib/mcp/handler");
    return handleMcpRequest(request);
  }

  function rpcRequest(name: string, args: Record<string, unknown>): Request {
    return new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer mm_test",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
  }

  it("token read calling a write tool -> HTTP 403 and nothing executed", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    registerTool(tool);
    authenticateBearer.mockResolvedValue({
      ok: true,
      token: { tokenId: TOKEN, ownerId: OWNER, scope: "read", tokenName: "t" },
    });

    const response = await handle(
      rpcRequest("probe_charge", {
        idempotency_key: "idem-key-0001",
        amount_cents: 100,
        description: "cafe",
      }),
    );
    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: { code?: number } };
    expect(payload.error?.code).toBe(SCOPE_FORBIDDEN_ERROR_CODE);
    expect(body).not.toHaveBeenCalled();
    expect(store.rows()).toHaveLength(0);
  });

  it("write token without idempotency_key -> HTTP 400 / JSON-RPC -32602, nothing executed", async () => {
    const store = createMemoryIdempotencyStore();
    const { tool, body } = makeTool(store);
    registerTool(tool);
    authenticateBearer.mockResolvedValue({
      ok: true,
      token: { tokenId: TOKEN, ownerId: OWNER, scope: "write", tokenName: "t" },
    });

    const missing = await handle(
      rpcRequest("probe_charge", { amount_cents: 100, description: "cafe" }),
    );
    expect(missing.status).toBe(400);
    const missingPayload = (await missing.json()) as {
      error?: { code?: number; message?: string };
    };
    expect(missingPayload.error?.code).toBe(INVALID_ENVELOPE_ERROR_CODE);
    expect(missingPayload.error?.code).toBe(-32602);
    expect(missingPayload.error?.message).toContain("idempotency_key obrigatório");

    const tooShort = await handle(
      rpcRequest("probe_charge", {
        idempotency_key: "short",
        amount_cents: 100,
        description: "cafe",
      }),
    );
    expect(tooShort.status).toBe(400);
    const shortPayload = (await tooShort.json()) as { error?: { code?: number } };
    expect(shortPayload.error?.code).toBe(-32602);

    expect(body).not.toHaveBeenCalled();
    expect(store.rows()).toHaveLength(0);
  });

  it("write token reusing a key with a different payload -> HTTP 409", async () => {
    const store = storeHolder.store as ReturnType<typeof createMemoryIdempotencyStore>;
    const { tool, body } = makeTool(store);
    registerTool(tool);
    await store.claim({
      ownerId: OWNER,
      tokenId: TOKEN,
      tool: "probe_charge",
      idempotencyKey: "idem-key-0001",
      requestHash: hashPayload({ amount_cents: 1500, description: "mercado" }),
    });
    await store.complete("mem-1", ok({ created: true }));
    authenticateBearer.mockResolvedValue({
      ok: true,
      token: { tokenId: TOKEN, ownerId: OWNER, scope: "write", tokenName: "t" },
    });

    const response = await handle(
      rpcRequest("probe_charge", {
        idempotency_key: "idem-key-0001",
        amount_cents: 1600,
        description: "mercado",
      }),
    );
    expect(response.status).toBe(409);
    const payload = (await response.json()) as {
      error?: { code?: number; message?: string };
    };
    expect(payload.error?.code).toBe(IDEMPOTENCY_CONFLICT_ERROR_CODE);
    expect(payload.error?.message).toContain("409 Conflict");
    expect(body).not.toHaveBeenCalled();
  });
});
