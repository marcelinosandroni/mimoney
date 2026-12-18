import { createHash, randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const URL = process.env.LOCAL_API_URL ?? "";
const SERVICE = process.env.LOCAL_SERVICE_ROLE_KEY ?? "";
const LOCAL_ENV_READY = Boolean(URL && SERVICE);

const adminClient = createClient(URL || "http://127.0.0.1:54321", SERVICE || "dummy", {
  auth: { persistSession: false, autoRefreshToken: false },
});

vi.mock("@/lib/server/supabase/admin", () => ({ supabaseAdmin: adminClient }));

const suffix = Date.now().toString(36);
const email = `mcp-transfer-${suffix}@example.com`;
const password = `s3nha-forte-${suffix}`;
const TOKEN = randomUUID();

let userId = "";
let ownerId = "";
let cashAccountId = "";
let cdbAccountId = "";
let inactiveAccountId = "";

function textOf(result: CallToolResult): string {
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  return (result.structuredContent ?? {}) as Record<string, unknown>;
}

const writeCtx = () => ({
  tokenId: TOKEN,
  ownerId,
  scope: "write" as const,
  tokenName: `it-transfer-${suffix}`,
});

const readCtx = () => ({
  tokenId: TOKEN,
  ownerId,
  scope: "read" as const,
});

async function call(
  name: string,
  input: unknown,
  context: Record<string, unknown> = writeCtx(),
): Promise<CallToolResult> {
  const { findTool } = await import("@/lib/mcp/registry");
  const tool = findTool(name);
  if (!tool) throw new Error(`tool not registered: ${name}`);
  return tool.handler(input, context as never);
}

async function countRows(table: "transfers" | "transactions", extra?: [string, string]) {
  let query = adminClient
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("owner_id", ownerId);
  if (extra) query = query.eq(extra[0], extra[1]);
  const { count, error } = await query;
  if (error) throw new Error(`${table} count: ${error.message}`);
  return count ?? 0;
}

// Opt-in against the LOCAL Supabase stack (never production). Run with:
//   eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' \
//     | sed -e 's/^API_URL=/export LOCAL_API_URL=/' \
//           -e 's/^ANON_KEY=/export LOCAL_ANON_KEY=/' \
//           -e 's/^SERVICE_ROLE_KEY=/export LOCAL_SERVICE_ROLE_KEY=/' )"
//   pnpm vitest run tests/integration/mcp-transfers.test.ts
//
// TASK-4.4 acceptance criteria against REAL Postgres + the REAL registered
// tool (production Supabase source → public.create_transfer RPC): the pair is
// persisted atomically (header + 2 legs), get_realized is unchanged and
// get_balance only redistributes; replay with the same key does not duplicate;
// dry_run persists nothing; invalid legs are rejected without a single leg.
describe.skipIf(!LOCAL_ENV_READY)("local DB: MCP create_transfer (2 legs)", () => {
  beforeAll(async () => {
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
      name: `it-transfer-${suffix}`,
      token_hash: tokenHash,
      scope: "write",
    });
    if (token.error) throw new Error(`mcp_tokens insert: ${token.error.message}`);

    const cash = await adminClient
      .from("accounts")
      .insert({
        owner_id: ownerId,
        name: `Caixa ${suffix}`,
        kind: "cash",
        opening_cents: 100_000,
      })
      .select("id")
      .single();
    if (cash.error || !cash.data) throw new Error(`cash account: ${cash.error?.message}`);
    cashAccountId = (cash.data as { id: string }).id;

    const cdb = await adminClient
      .from("accounts")
      .insert({
        owner_id: ownerId,
        name: `CDB ${suffix}`,
        kind: "liquidity",
        opening_cents: 0,
      })
      .select("id")
      .single();
    if (cdb.error || !cdb.data) throw new Error(`cdb account: ${cdb.error?.message}`);
    cdbAccountId = (cdb.data as { id: string }).id;

    const inactive = await adminClient
      .from("accounts")
      .insert({
        owner_id: ownerId,
        name: `Inativa ${suffix}`,
        kind: "bank",
        opening_cents: 0,
        is_active: false,
      })
      .select("id")
      .single();
    if (inactive.error || !inactive.data) {
      throw new Error(`inactive account: ${inactive.error?.message}`);
    }
    inactiveAccountId = (inactive.data as { id: string }).id;

    // Importing the registry self-registers the builtin tools (read + write)
    // with lazy sources, which resolve to the mocked adminClient above.
    await import("@/lib/mcp/registry");
  });

  afterAll(async () => {
    if (ownerId) {
      await adminClient.from("transactions").delete().eq("owner_id", ownerId);
      await adminClient.from("transfers").delete().eq("owner_id", ownerId);
      await adminClient.from("accounts").delete().eq("owner_id", ownerId);
      await adminClient.from("mcp_idempotency").delete().eq("owner_id", ownerId);
      await adminClient.from("audit_log").delete().eq("owner_id", ownerId);
      await adminClient.from("mcp_tokens").delete().eq("owner_id", ownerId);
    }
    if (userId) {
      await adminClient.auth.admin.deleteUser(userId);
    }
  });

  it("persists the atomic pair, keeps realized neutral and redistributes balance", async () => {
    // Seed one income row directly so realized is non-zero before the transfer.
    const seed = await adminClient.from("transactions").insert({
      owner_id: ownerId,
      occurred_on: "2026-12-05",
      account_id: cashAccountId,
      direction: "in",
      amount_cents: 5_000,
      description: "Entrada seed",
      source: "manual",
    });
    if (seed.error) throw new Error(`seed transaction: ${seed.error.message}`);

    const beforeRealized = await call(
      "get_realized",
      { from: "2026-12-01", to: "2026-12-31" },
      readCtx(),
    );
    expect(beforeRealized.isError).toBeUndefined();
    expect(payloadOf(beforeRealized)).toMatchObject({
      entriesCents: 5_000,
      exitsCents: 0,
      netCents: 5_000,
      consideredCount: 1,
    });

    const args = {
      idempotency_key: `tr-create-${suffix}`,
      from_account_id: cashAccountId,
      to_account_id: cdbAccountId,
      amount_cents: 20_000,
      occurred_on: "2026-12-16",
      description: "Aplicação CDB integração",
      kind: "cdb_apply",
    };
    const created = await call("create_transfer", args);
    expect(created.isError).toBeUndefined();
    const transfer = payloadOf(created).transfer as Record<string, unknown>;
    const legs = payloadOf(created).legs as Record<string, unknown>[];
    expect(transfer).toMatchObject({
      fromAccountId: cashAccountId,
      toAccountId: cdbAccountId,
      amountCents: 20_000,
      occurredOn: "2026-12-16",
      kind: "cdb_apply",
      note: "Aplicação CDB integração",
    });
    expect(legs).toHaveLength(2);
    expect(legs[0]).toMatchObject({
      transferId: transfer.id,
      accountId: cashAccountId,
      direction: "out",
      amountCents: 20_000,
      source: "system",
      isRefund: false,
      categoryId: null,
    });
    expect(legs[1]).toMatchObject({
      transferId: transfer.id,
      accountId: cdbAccountId,
      direction: "in",
      amountCents: 20_000,
      source: "system",
      isRefund: false,
      categoryId: null,
    });
    expect(String(legs[0]?.id)).not.toBe(String(legs[1]?.id));

    expect(await countRows("transfers")).toBe(1);
    expect(await countRows("transactions", ["transfer_id", String(transfer.id)])).toBe(2);

    // get_balance: money moved from cash to CDB, available total unchanged.
    const balance = await call("get_balance", { date: "2026-12-18" }, readCtx());
    expect(balance.isError).toBeUndefined();
    const balancePayload = payloadOf(balance) as {
      availableCents: number;
      components: { accountId: string; balanceCents: number }[];
    };
    expect(balancePayload.availableCents).toBe(105_000);
    const component = (id: string) =>
      balancePayload.components.find((line) => line.accountId === id)?.balanceCents;
    expect(component(cashAccountId)).toBe(85_000);
    expect(component(cdbAccountId)).toBe(20_000);

    // get_realized: transfer legs are excluded — totals/count unchanged.
    const afterRealized = await call(
      "get_realized",
      { from: "2026-12-01", to: "2026-12-31" },
      readCtx(),
    );
    expect(afterRealized.isError).toBeUndefined();
    expect(payloadOf(afterRealized)).toMatchObject({
      entriesCents: 5_000,
      exitsCents: 0,
      netCents: 5_000,
      consideredCount: 1,
      excluded: { transferLegsCount: 2 },
    });

    // Idempotent replay: same key + payload returns the stored result, no new rows.
    const replay = await call("create_transfer", { ...args });
    expect(replay.isError).toBeUndefined();
    expect(replay.structuredContent).toEqual(created.structuredContent);
    expect(await countRows("transfers")).toBe(1);
    expect(await countRows("transactions", ["transfer_id", String(transfer.id)])).toBe(2);

    // Same key + different payload -> 409 conflict.
    const conflict = await call("create_transfer", { ...args, amount_cents: 99_000 });
    expect(conflict.isError).toBe(true);
    expect(textOf(conflict)).toContain("409 Conflict");
    expect(await countRows("transfers")).toBe(1);

    // dry_run: validates and previews, persists nothing (no idempotency row).
    const dry = await call("create_transfer", {
      idempotency_key: `tr-dry-${suffix}`,
      dry_run: true,
      from_account_id: cashAccountId,
      to_account_id: cdbAccountId,
      amount_cents: 1_000,
      occurred_on: "2026-12-17",
    });
    expect(dry.isError).toBeUndefined();
    expect(payloadOf(dry)).toMatchObject({ dryRun: true, action: "create" });
    expect(await countRows("transfers")).toBe(1);
    expect(await countRows("transactions")).toBe(3);
    const dryIdem = await adminClient
      .from("mcp_idempotency")
      .select("id")
      .eq("owner_id", ownerId)
      .eq("idempotency_key", `tr-dry-${suffix}`);
    expect(dryIdem.error).toBeNull();
    expect(dryIdem.data ?? []).toHaveLength(0);

    // Invalid legs are rejected before persistence (never a single leg).
    const sameAccount = await call("create_transfer", {
      idempotency_key: `tr-same-${suffix}`,
      from_account_id: cashAccountId,
      to_account_id: cashAccountId,
      amount_cents: 1_000,
      occurred_on: "2026-12-17",
    });
    expect(sameAccount.isError).toBe(true);
    expect(textOf(sameAccount)).toContain("different accounts");

    const inactiveLeg = await call("create_transfer", {
      idempotency_key: `tr-inactive-${suffix}`,
      from_account_id: cashAccountId,
      to_account_id: inactiveAccountId,
      amount_cents: 1_000,
      occurred_on: "2026-12-17",
    });
    expect(inactiveLeg.isError).toBe(true);
    expect(textOf(inactiveLeg)).toContain("not active");

    expect(await countRows("transfers")).toBe(1);
    expect(await countRows("transactions")).toBe(3);

    // Read token gets 403 and writes nothing.
    const forbidden = await call(
      "create_transfer",
      {
        idempotency_key: `tr-read-${suffix}`,
        from_account_id: cashAccountId,
        to_account_id: cdbAccountId,
        amount_cents: 1_000,
        occurred_on: "2026-12-17",
      },
      readCtx(),
    );
    expect(forbidden.isError).toBe(true);
    expect(textOf(forbidden)).toContain("403 Forbidden");
    expect(await countRows("transfers")).toBe(1);
  });
});
