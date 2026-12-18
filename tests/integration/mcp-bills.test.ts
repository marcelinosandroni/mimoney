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
const email = `mcp-bills-${suffix}@example.com`;
const password = `s3nha-forte-${suffix}`;
const TOKEN = randomUUID();

let userId = "";
let ownerId = "";
let cashAccountId = "";
let outCategoryId = "";

function textOf(result: CallToolResult): string {
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  return (result.structuredContent ?? {}) as Record<string, unknown>;
}

function billOf(result: CallToolResult): Record<string, unknown> {
  return payloadOf(result).bill as Record<string, unknown>;
}

const writeCtx = () => ({
  tokenId: TOKEN,
  ownerId,
  scope: "write" as const,
  tokenName: `it-bills-${suffix}`,
});

const readCtx = () => ({
  tokenId: TOKEN,
  ownerId,
  scope: "read" as const,
});

let callCount = 0;

async function call(
  name: string,
  input: unknown,
  context: Record<string, unknown> = writeCtx(),
): Promise<CallToolResult> {
  const { findTool } = await import("@/lib/mcp/registry");
  const tool = findTool(name);
  if (!tool) throw new Error(`tool not registered: ${name}`);
  callCount += 1;
  return tool.handler(input, context as never);
}

async function txCount(): Promise<number> {
  const { count, error } = await adminClient
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", ownerId);
  if (error) throw new Error(`txCount: ${error.message}`);
  return count ?? 0;
}

async function billRow(id: string) {
  const { data, error } = await adminClient
    .from("bills")
    .select(
      "id, status, paid_transaction_id, description, amount_min_cents, amount_max_cents, due_on",
    )
    .eq("owner_id", ownerId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`billRow: ${error.message}`);
  return data as {
    id: string;
    status: string;
    paid_transaction_id: string | null;
    description: string;
    amount_min_cents: number;
    amount_max_cents: number;
    due_on: string | null;
  } | null;
}

/**
 * Opt-in against the LOCAL Supabase stack (never production). Run with:
 *   eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' \
 *     | sed -e 's/^API_URL=/export LOCAL_API_URL=/' \
 *           -e 's/^ANON_KEY=/export LOCAL_ANON_KEY=/' \
 *           -e 's/^SERVICE_ROLE_KEY=/export LOCAL_SERVICE_ROLE_KEY=/' )"
 *   pnpm vitest run tests/integration/mcp-bills.test.ts
 *
 * TASK-4.3 acceptance criteria against REAL Postgres + the REAL registered
 * tools (production Supabase bill write source, idempotency sink and audit
 * dispatcher): upsert_bill creates/updates with validation; mark_bill_paid
 * creates exactly ONE transaction and flips the bill to pago/recebido even on
 * retries; link_refund pairs refund -> purchase and adjusts get_realized.
 */
describe.skipIf(!LOCAL_ENV_READY)("local DB: MCP bills/refunds write tools", () => {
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
      name: `it-bills-${suffix}`,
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

    const category = await adminClient
      .from("categories")
      .insert({
        owner_id: ownerId,
        name: `mercado ${suffix}`,
        direction: "out",
      })
      .select("id")
      .single();
    if (category.error || !category.data) {
      throw new Error(`category: ${category.error?.message}`);
    }
    outCategoryId = (category.data as { id: string }).id;

    await import("@/lib/mcp/registry");
  });

  afterAll(async () => {
    if (ownerId) {
      await adminClient.from("bills").delete().eq("owner_id", ownerId);
      await adminClient.from("transactions").delete().eq("owner_id", ownerId);
      await adminClient.from("transfers").delete().eq("owner_id", ownerId);
      await adminClient.from("categories").delete().eq("owner_id", ownerId);
      await adminClient.from("accounts").delete().eq("owner_id", ownerId);
      await adminClient.from("mcp_idempotency").delete().eq("owner_id", ownerId);
      await adminClient.from("audit_log").delete().eq("owner_id", ownerId);
      await adminClient.from("mcp_tokens").delete().eq("owner_id", ownerId);
    }
    if (userId) {
      await adminClient.auth.admin.deleteUser(userId);
    }
  });

  const billId = `it-bill-${suffix}-galinhas`;

  it("upsert_bill: dry_run previews, create persists, retry replays, update changes and invalid range is refused", async () => {
    const createArgs = {
      id: billId,
      kind: "pagar",
      description: "3 galinhas + 1 galo",
      amount_min_cents: 11_000,
      amount_max_cents: 11_000,
      precision: "exact",
      due_on: "2026-12-18",
      status: "aberto",
      recurrence: "none",
      priority: 2,
    };

    const preview = await call("upsert_bill", {
      idempotency_key: `bill-dry-${suffix}`,
      dry_run: true,
      ...createArgs,
    });
    expect(preview.isError).toBeUndefined();
    expect(payloadOf(preview)).toMatchObject({
      dryRun: true,
      created: true,
      updated: false,
    });
    expect(await billRow(billId)).toBeNull();

    const created = await call("upsert_bill", {
      idempotency_key: `bill-create-${suffix}`,
      ...createArgs,
    });
    expect(created.isError).toBeUndefined();
    expect(payloadOf(created)).toMatchObject({
      dryRun: false,
      created: true,
      updated: false,
    });
    expect(billOf(created)).toMatchObject({
      id: billId,
      kind: "pagar",
      amountMinCents: 11_000,
      amountMaxCents: 11_000,
      precision: "exact",
      dueOn: "2026-12-18",
      status: "aberto",
      paidTransactionId: null,
    });
    expect(await billRow(billId)).toMatchObject({
      id: billId,
      status: "aberto",
      paid_transaction_id: null,
    });

    const replayed = await call("upsert_bill", {
      idempotency_key: `bill-create-${suffix}`,
      ...createArgs,
    });
    expect(replayed).toEqual(created);

    const updated = await call("upsert_bill", {
      idempotency_key: `bill-update-${suffix}`,
      ...createArgs,
      description: "Galinhas (atualizado)",
      amount_min_cents: 12_000,
      amount_max_cents: 12_000,
    });
    expect(updated.isError).toBeUndefined();
    expect(payloadOf(updated)).toMatchObject({ created: false, updated: true });
    expect(billOf(updated)).toMatchObject({
      description: "Galinhas (atualizado)",
      amountMinCents: 12_000,
      amountMaxCents: 12_000,
    });
    expect(await billRow(billId)).toMatchObject({
      description: "Galinhas (atualizado)",
      amount_min_cents: 12_000,
      amount_max_cents: 12_000,
    });

    const invalid = await call("upsert_bill", {
      idempotency_key: `bill-invalid-${suffix}`,
      ...createArgs,
      id: `it-bill-${suffix}-invalid`,
      amount_min_cents: 5_000,
      amount_max_cents: 6_000,
      precision: "exact",
    });
    expect(invalid.isError).toBe(true);
    expect(textOf(invalid)).toContain("exact");
    expect(await billRow(`it-bill-${suffix}-invalid`)).toBeNull();
  });

  it("mark_bill_paid: creates ONE transaction, flips bill to pago, chains recurrence, retries never duplicate", async () => {
    const payBillId = `it-bill-${suffix}-luz`;
    const created = await call("upsert_bill", {
      idempotency_key: `bill-pay-create-${suffix}`,
      id: payBillId,
      kind: "pagar",
      description: "Conta de luz",
      amount_min_cents: 11_000,
      amount_max_cents: 11_000,
      precision: "exact",
      due_on: "2026-12-18",
      status: "aberto",
      recurrence: "monthly",
      priority: 1,
    });
    expect(created.isError).toBeUndefined();

    const beforeBalance = await call("get_balance", { date: "2026-12-18" }, readCtx());
    expect(payloadOf(beforeBalance).availableCents).toBe(100_000);

    const dry = await call("mark_bill_paid", {
      idempotency_key: `bill-pay-dry-${suffix}`,
      dry_run: true,
      bill_id: payBillId,
      paid_on: "2026-12-18",
    });
    expect(dry.isError).toBeUndefined();
    expect(payloadOf(dry)).toMatchObject({
      dryRun: true,
      billId: payBillId,
      status: "pago",
    });
    expect(payloadOf(dry).transaction).toMatchObject({
      id: null,
      direction: "out",
      amountCents: 11_000,
      externalHash: `bill:${payBillId}:2026-12`,
    });
    expect(await txCount()).toBe(0);
    expect(await billRow(payBillId)).toMatchObject({
      status: "aberto",
      paid_transaction_id: null,
    });

    const payArgs = {
      idempotency_key: `bill-pay-${suffix}`,
      bill_id: payBillId,
      paid_on: "2026-12-18",
    };
    const paid = await call("mark_bill_paid", payArgs);
    expect(paid.isError).toBeUndefined();
    const paidTx = payloadOf(paid).transaction as Record<string, unknown>;
    expect(payloadOf(paid)).toMatchObject({
      dryRun: false,
      billId: payBillId,
      status: "pago",
    });
    expect(paidTx).toMatchObject({
      occurredOn: "2026-12-18",
      direction: "out",
      amountCents: 11_000,
      externalHash: `bill:${payBillId}:2026-12`,
      alreadyExisted: false,
    });
    expect(typeof paidTx.id).toBe("string");
    expect(await txCount()).toBe(1);
    expect(await billRow(payBillId)).toMatchObject({
      status: "pago",
      paid_transaction_id: paidTx.id,
    });

    // Next monthly occurrence created deterministically, open and unpaid.
    expect(payloadOf(paid).nextBill).toMatchObject({
      id: `${payBillId}-2027-01`,
      dueOn: "2027-01-18",
      status: "aberto",
      paidTransactionId: null,
    });
    expect(await billRow(`${payBillId}-2027-01`)).toMatchObject({
      status: "aberto",
      paid_transaction_id: null,
    });

    const afterBalance = await call("get_balance", { date: "2026-12-18" }, readCtx());
    expect(payloadOf(afterBalance).availableCents).toBe(89_000);

    // Retry same idempotency_key replays the stored result, no second row.
    const retried = await call("mark_bill_paid", payArgs);
    expect(retried).toEqual(paid);
    expect(await txCount()).toBe(1);

    // Different key on an already-paid bill is refused, still one transaction.
    const second = await call("mark_bill_paid", {
      idempotency_key: `bill-pay-again-${suffix}`,
      bill_id: payBillId,
      paid_on: "2026-12-19",
    });
    expect(second.isError).toBe(true);
    expect(await txCount()).toBe(1);

    // Race guard: even if the bill row is forced back to unpaid, the
    // deterministic external_hash reuses the SAME ledger transaction.
    await adminClient
      .from("bills")
      .update({ status: "aberto", paid_transaction_id: null })
      .eq("owner_id", ownerId)
      .eq("id", payBillId);
    const raced = await call("mark_bill_paid", {
      idempotency_key: `bill-pay-race-${suffix}`,
      bill_id: payBillId,
      paid_on: "2026-12-18",
    });
    expect(raced.isError).toBeUndefined();
    expect((payloadOf(raced).transaction as Record<string, unknown>).id).toBe(paidTx.id);
    expect((payloadOf(raced).transaction as Record<string, unknown>).alreadyExisted).toBe(
      true,
    );
    expect(await txCount()).toBe(1);
    expect(await billRow(payBillId)).toMatchObject({
      status: "pago",
      paid_transaction_id: paidTx.id,
    });
  });

  it("link_refund: pairs refund with purchase and adjusts get_realized (partial and full)", async () => {
    // Purchase 50.00 via the real create_transaction tool.
    const purchase = await call("create_transaction", {
      idempotency_key: `bill-refund-purchase-${suffix}`,
      occurred_on: "2026-12-18",
      account_id: cashAccountId,
      direction: "out",
      amount_cents: 5_000,
      category_id: outCategoryId,
      description: "Compra estornável",
    });
    expect(purchase.isError).toBeUndefined();
    const purchaseId = (
      (payloadOf(purchase).transaction ?? {}) as Record<string, unknown>
    ).id as string;
    expect(typeof purchaseId).toBe("string");

    // Refund row (imports create these directly with is_refund=true, in).
    const refundInsert = await adminClient
      .from("transactions")
      .insert({
        owner_id: ownerId,
        occurred_on: "2026-12-18",
        account_id: cashAccountId,
        direction: "in",
        amount_cents: 2_000,
        category_id: outCategoryId,
        description: "Estorno parcial",
        is_refund: true,
      })
      .select("id")
      .single();
    if (refundInsert.error || !refundInsert.data) {
      throw new Error(`refund insert: ${refundInsert.error?.message}`);
    }
    const refundId = (refundInsert.data as { id: string }).id;

    // Before pairing: bill expense 110.00 + purchase 50.00; refund pending
    // (never income, not yet netted against the purchase).
    const before = await call(
      "get_realized",
      { from: "2026-12-18", to: "2026-12-18" },
      readCtx(),
    );
    expect(before.isError).toBeUndefined();
    expect(payloadOf(before).exitsCents).toBe(16_000);
    expect(payloadOf(before).entriesCents).toBe(0);

    const dry = await call("link_refund", {
      idempotency_key: `bill-refund-dry-${suffix}`,
      dry_run: true,
      refund_id: refundId,
      purchase_id: purchaseId,
    });
    expect(dry.isError).toBeUndefined();
    expect(payloadOf(dry)).toMatchObject({
      dryRun: true,
      alreadyLinked: false,
      refundId,
      purchaseId,
      refundCents: 2_000,
      purchaseCents: 5_000,
      kind: "partial",
    });
    const stillNull = await adminClient
      .from("transactions")
      .select("refund_of_id")
      .eq("id", refundId)
      .single();
    expect(stillNull.data).toEqual({ refund_of_id: null });

    const linked = await call("link_refund", {
      idempotency_key: `bill-refund-link-${suffix}`,
      refund_id: refundId,
      purchase_id: purchaseId,
    });
    expect(linked.isError).toBeUndefined();
    expect(payloadOf(linked)).toMatchObject({
      dryRun: false,
      alreadyLinked: false,
      kind: "partial",
    });
    const row = await adminClient
      .from("transactions")
      .select("refund_of_id")
      .eq("id", refundId)
      .single();
    expect(row.data).toEqual({ refund_of_id: purchaseId });

    // After partial pairing: exits = 110.00 + (50.00 - 20.00) = 140.00.
    const after = await call(
      "get_realized",
      { from: "2026-12-18", to: "2026-12-18" },
      readCtx(),
    );
    expect(payloadOf(after).exitsCents).toBe(14_000);
    expect(payloadOf(after).entriesCents).toBe(0);

    const relinked = await call("link_refund", {
      idempotency_key: `bill-refund-relink-${suffix}`,
      refund_id: refundId,
      purchase_id: purchaseId,
    });
    expect(relinked.isError).toBeUndefined();
    expect(payloadOf(relinked)).toMatchObject({ alreadyLinked: true, kind: "partial" });

    // Refund bigger than the purchase is refused.
    const purchase2 = await call("create_transaction", {
      idempotency_key: `bill-refund-purchase2-${suffix}`,
      occurred_on: "2026-12-18",
      account_id: cashAccountId,
      direction: "out",
      amount_cents: 1_000,
      description: "Compra pequena",
    });
    const purchase2Id = (
      (payloadOf(purchase2).transaction ?? {}) as Record<string, unknown>
    ).id as string;
    const tooBig = await call("link_refund", {
      idempotency_key: `bill-refund-toobig-${suffix}`,
      refund_id: refundId,
      purchase_id: purchase2Id,
    });
    expect(tooBig.isError).toBe(true);
    expect(textOf(tooBig)).toContain("maior que a compra");

    // Full refund on purchase2: both legs leave the realized totals.
    const refund2 = await adminClient
      .from("transactions")
      .insert({
        owner_id: ownerId,
        occurred_on: "2026-12-18",
        account_id: cashAccountId,
        direction: "in",
        amount_cents: 1_000,
        category_id: outCategoryId,
        description: "Estorno integral",
        is_refund: true,
      })
      .select("id")
      .single();
    if (refund2.error || !refund2.data)
      throw new Error(`refund2 insert: ${refund2.error?.message}`);
    const refund2Id = (refund2.data as { id: string }).id;

    const beforeFull = await call(
      "get_realized",
      { from: "2026-12-18", to: "2026-12-18" },
      readCtx(),
    );
    expect(payloadOf(beforeFull).exitsCents).toBe(15_000);

    const full = await call("link_refund", {
      idempotency_key: `bill-refund-full-${suffix}`,
      refund_id: refund2Id,
      purchase_id: purchase2Id,
    });
    expect(full.isError).toBeUndefined();
    expect(payloadOf(full)).toMatchObject({
      kind: "full",
      refundCents: 1_000,
      purchaseCents: 1_000,
    });
    const afterFull = await call(
      "get_realized",
      { from: "2026-12-18", to: "2026-12-18" },
      readCtx(),
    );
    expect(payloadOf(afterFull).exitsCents).toBe(14_000);
    expect(payloadOf(afterFull).entriesCents).toBe(0);
  });

  it("writes are audited (one row per call, redacted idempotency key, ok=true) and read token gets 403", async () => {
    const forbidden = await call(
      "mark_bill_paid",
      {
        idempotency_key: `bill-read-${suffix}`,
        bill_id: billId,
        paid_on: "2026-12-18",
      },
      readCtx(),
    );
    expect(forbidden.isError).toBe(true);
    expect(textOf(forbidden)).toContain("403 Forbidden");

    const audit = await adminClient
      .from("audit_log")
      .select("tool, ok, dry_run, idempotency_key, params, result_summary")
      .eq("owner_id", ownerId);
    expect(audit.error).toBeNull();
    const rows = audit.data ?? [];
    const tools = new Set(rows.map((row) => row.tool));
    expect(tools.has("upsert_bill")).toBe(true);
    expect(tools.has("mark_bill_paid")).toBe(true);
    expect(tools.has("link_refund")).toBe(true);
    // Replay rows are audited too, so total >= distinct successful calls.
    expect(rows.length).toBe(callCount);
    for (const row of rows) {
      if (row.ok) expect(row.result_summary).toBeTruthy();
      const params = (row.params ?? {}) as Record<string, unknown>;
      if ("idempotency_key" in params) {
        expect(params.idempotency_key).toBe("[REDACTED]");
      }
    }
    const forbiddenRow = rows.find(
      (row) => row.idempotency_key === `bill-read-${suffix}`,
    );
    expect(forbiddenRow).toMatchObject({ tool: "mark_bill_paid", ok: false });
  });
});
