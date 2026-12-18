import { createHash } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("server-only", () => ({}));

const URL = process.env.LOCAL_API_URL ?? "";
const ANON = process.env.LOCAL_ANON_KEY ?? "";
const SERVICE = process.env.LOCAL_SERVICE_ROLE_KEY ?? "";
const LOCAL_ENV_READY = Boolean(URL && ANON && SERVICE);

const adminClient = createClient(URL || "http://127.0.0.1:54321", SERVICE || "dummy", {
  auth: { persistSession: false, autoRefreshToken: false },
});

vi.mock("@/lib/server/supabase/admin", () => ({ supabaseAdmin: adminClient }));

const suffix = Date.now().toString(36);
const email = `mcp-idem-${suffix}@example.com`;
const password = `s3nha-forte-${suffix}`;
const TOOL = "probe_charge_it";
const TOKEN = "44444444-4444-4444-4444-444444444444";

let userId = "";
let ownerId = "";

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
type BodyMock = ReturnType<typeof vi.fn<ChargeBody>>;

// Opt-in against the LOCAL Supabase stack (never production). Run with:
//   eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' \
//     | sed -e 's/^API_URL=/export LOCAL_API_URL=/' \
//           -e 's/^ANON_KEY=/export LOCAL_ANON_KEY=/' \
//           -e 's/^SERVICE_ROLE_KEY=/export LOCAL_SERVICE_ROLE_KEY=/')"
//   pnpm vitest run tests/integration/mcp-idempotency.test.ts
// Creates a throwaway user, exercises the REAL mcp_idempotency table and
// audit_log through the production store + write wrapper, then cleans up.
describe.skipIf(!LOCAL_ENV_READY)("local DB: MCP write idempotency + audit", () => {
  beforeAll(async () => {
    // The audit dispatcher wrapper only writes when these are present.
    process.env.NEXT_PUBLIC_SUPABASE_URL = URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;

    const created = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (created.error || !created.data.user) {
      throw new Error(`createUser: ${created.error?.message}`);
    }
    userId = created.data.user.id;
    ownerId = userId;

    const tokenHash = createHash("sha256").update(`it-token-${suffix}`).digest("hex");
    const token = await adminClient.from("mcp_tokens").insert({
      id: TOKEN,
      owner_id: ownerId,
      name: `it-${suffix}`,
      token_hash: tokenHash,
      scope: "write",
    });
    if (token.error) throw new Error(`mcp_tokens insert: ${token.error.message}`);

    const { clearToolRegistry } = await import("@/lib/mcp/registry");
    clearToolRegistry();
  });

  afterAll(async () => {
    const { clearToolRegistry } = await import("@/lib/mcp/registry");
    clearToolRegistry();
    if (ownerId) {
      await adminClient.from("mcp_idempotency").delete().eq("owner_id", ownerId);
      await adminClient.from("audit_log").delete().eq("owner_id", ownerId);
      await adminClient.from("mcp_tokens").delete().eq("owner_id", ownerId);
    }
    if (userId) {
      await adminClient.auth.admin.deleteUser(userId);
    }
  });

  async function build(withBody?: BodyMock) {
    const { createSupabaseIdempotencyStore } = await import("@/lib/mcp/idempotency-sink");
    const { buildWriteTool } = await import("@/lib/mcp/write");
    const { clearToolRegistry, registerTool, findTool } = await import(
      "@/lib/mcp/registry"
    );
    const store = createSupabaseIdempotencyStore(adminClient);
    const body: BodyMock =
      withBody ??
      vi.fn<ChargeBody>(async (args: ChargeArgs) =>
        ok({
          created: true,
          amountCents: args.amount_cents,
          description: args.description,
        }),
      );
    clearToolRegistry();
    const tool = buildWriteTool({
      name: TOOL,
      description: "probe write tool (integration)",
      schema: ChargeInput,
      store,
      body,
    });
    registerTool(tool);
    const handler = findTool(TOOL)?.handler;
    if (!handler) throw new Error("probe tool not registered");
    return { handler, body, store };
  }

  const writeCtx = () => ({
    tokenId: TOKEN,
    ownerId,
    scope: "write" as const,
  });

  it("retry with same key replays the stored result from Postgres without re-running the body", async () => {
    const { handler, body } = await build();
    const args = {
      idempotency_key: `k-retry-${suffix}`,
      amount_cents: 1500,
      description: "mercado",
    };

    const first = await handler(args, writeCtx());
    const second = await handler(args, writeCtx());
    expect(body).toHaveBeenCalledTimes(1);
    expect(first.isError).toBeUndefined();
    expect(second).toEqual(first);
    expect(textOf(second)).toContain('"created":true');

    const { data, error } = await adminClient
      .from("mcp_idempotency")
      .select("status, result, idempotency_key, request_hash, completed_at")
      .eq("owner_id", ownerId)
      .eq("tool", TOOL);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(data?.[0]?.status).toBe("done");
    expect(data?.[0]?.completed_at).not.toBeNull();
    expect(data?.[0]?.result).toEqual(first);
  });

  it("same key with different payload -> 409 conflict, row untouched", async () => {
    const { handler, body } = await build();
    const key = `k-conflict-${suffix}`;
    await handler(
      { idempotency_key: key, amount_cents: 1500, description: "mercado" },
      writeCtx(),
    );
    const before = await adminClient
      .from("mcp_idempotency")
      .select("request_hash")
      .eq("owner_id", ownerId)
      .eq("idempotency_key", key)
      .single();

    const conflict = await handler(
      { idempotency_key: key, amount_cents: 1600, description: "mercado" },
      writeCtx(),
    );
    expect(body).toHaveBeenCalledTimes(1);
    expect(conflict.isError).toBe(true);
    expect(textOf(conflict)).toContain("409 Conflict");
    expect(textOf(conflict)).toContain("payload diferente");

    const after = await adminClient
      .from("mcp_idempotency")
      .select("request_hash, status")
      .eq("owner_id", ownerId)
      .eq("idempotency_key", key)
      .single();
    expect(after.data).toEqual({ ...before.data, status: "done" });
  });

  it("dry_run executes the preview and persists 0 idempotency rows", async () => {
    const { handler, body } = await build();
    const key = `k-dry-${suffix}`;
    const preview = await handler(
      { idempotency_key: key, dry_run: true, amount_cents: 1500, description: "mercado" },
      writeCtx(),
    );
    expect(preview.isError).toBeUndefined();
    expect(body).toHaveBeenCalledTimes(1);
    expect(body.mock.calls[0]?.[1]).toMatchObject({ dryRun: true });

    const { data } = await adminClient
      .from("mcp_idempotency")
      .select("id")
      .eq("owner_id", ownerId)
      .eq("idempotency_key", key);
    expect(data).toHaveLength(0);
  });

  it("failed tool result releases the claim (no row), corrected retry stores the result", async () => {
    const body = vi
      .fn()
      .mockResolvedValueOnce({
        isError: true,
        content: [{ type: "text", text: "saldo insuficiente" }],
      } satisfies CallToolResult)
      .mockResolvedValueOnce(ok({ created: true }));
    const { handler } = await build(body);
    const key = `k-fail-${suffix}`;
    const args = { idempotency_key: key, amount_cents: 1500, description: "mercado" };

    const failed = await handler(args, writeCtx());
    expect(failed.isError).toBe(true);
    const none = await adminClient
      .from("mcp_idempotency")
      .select("id")
      .eq("owner_id", ownerId)
      .eq("idempotency_key", key);
    expect(none.data).toHaveLength(0);

    const retried = await handler(args, writeCtx());
    expect(retried.isError).toBeUndefined();
    expect(body).toHaveBeenCalledTimes(2);
    const done = await adminClient
      .from("mcp_idempotency")
      .select("status")
      .eq("owner_id", ownerId)
      .eq("idempotency_key", key)
      .single();
    expect(done.data?.status).toBe("done");
  });

  it("a pending claim (same key + payload) answers 409 without executing", async () => {
    const { handler, body, store } = await build();
    const key = `k-pending-${suffix}`;
    const args = { idempotency_key: key, amount_cents: 1500, description: "mercado" };
    const { hashPayload } = await import("@/lib/mcp/idempotency");
    await store.claim({
      ownerId,
      tokenId: TOKEN,
      tool: TOOL,
      idempotencyKey: key,
      requestHash: hashPayload({ amount_cents: 1500, description: "mercado" }),
    });

    const result = await handler(args, writeCtx());
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("409 Conflict");
    expect(textOf(result)).toContain("em execução");
    expect(body).not.toHaveBeenCalled();

    await adminClient
      .from("mcp_idempotency")
      .delete()
      .eq("owner_id", ownerId)
      .eq("idempotency_key", key);
  });

  it("read token -> 403; RLS: anon cannot read or write mcp_idempotency", async () => {
    const { handler, body } = await build();
    const forbidden = await handler(
      { idempotency_key: `k-read-${suffix}`, amount_cents: 100, description: "x" },
      { tokenId: TOKEN, ownerId, scope: "read" },
    );
    expect(forbidden.isError).toBe(true);
    expect(textOf(forbidden)).toContain("403 Forbidden");
    expect(body).not.toHaveBeenCalled();

    const anon = createClient(URL, ANON, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const select = await anon.from("mcp_idempotency").select("id");
    expect(select.data).toBeNull();
    expect(select.error).not.toBeNull();
    const insert = await anon.from("mcp_idempotency").insert({
      owner_id: ownerId,
      tool: TOOL,
      idempotency_key: `anon-${suffix}`,
      request_hash: "a".repeat(64),
    });
    expect(insert.error).not.toBeNull();
  });

  it("audit_log records dry_run=true and the sanitized idempotency_key for write calls", async () => {
    const { handler } = await build();
    const key = `k-audit-${suffix}`;
    const result = await handler(
      { idempotency_key: key, dry_run: true, amount_cents: 1500, description: "mercado" },
      { ...writeCtx(), tokenName: "t32-verify" } as never,
    );
    expect(result.isError).toBeUndefined();

    const { data, error } = await adminClient
      .from("audit_log")
      .select("tool, ok, dry_run, idempotency_key, params, result_summary")
      .eq("owner_id", ownerId)
      .eq("tool", TOOL)
      .eq("idempotency_key", key)
      .single();
    expect(error).toBeNull();
    const row = data;
    expect(row?.ok).toBe(true);
    expect(row?.dry_run).toBe(true);
    expect(row?.idempotency_key).toBe(key);
    // params redact the generic *key* pattern (dedicated column carries it).
    const params = (row?.params ?? {}) as Record<string, unknown>;
    expect(params.idempotency_key).toBe("[REDACTED]");
    expect(params.dry_run).toBe(true);
  });
});
