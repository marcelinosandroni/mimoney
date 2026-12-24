/**
 * MCP-01 — multi-tenant isolation + per-token rate limit on `/api/mcp`.
 *
 * Runs the REAL handler (`handleMcpRequest`), the REAL tool registry and the
 * REAL Supabase sources, with only `supabaseAdmin` swapped for an in-memory
 * fake (see `helpers/fake-supabase.ts`). The fake has NO implicit owner
 * filtering: a query sees exactly what its own `.eq("owner_id", ownerId)`
 * filters select — so a forgotten owner filter would leak owner A's data into
 * owner B's response and fail this suite.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase/admin", async () => {
  const { fakeSupabase } = await import("./helpers/fake-supabase");
  return { supabaseAdmin: fakeSupabase.client };
});

import { fakeSupabase, type Row } from "./helpers/fake-supabase";

const { sha256Hex } = await import("@/lib/mcp/auth");
const { handleMcpRequest, RATE_LIMITED_ERROR_CODE } = await import("@/lib/mcp/handler");
const { createSupabaseIdempotencyStore } = await import("@/lib/mcp/idempotency-sink");
const { listRecentAudit } = await import("@/lib/mcp/audit-read");
const { resetRateLimits } = await import("@/lib/server/rate-limit");

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const OWNER_C = "33333333-3333-4333-8333-333333333333";
const TOKEN_A = `mm_${"a".repeat(32)}`;
const TOKEN_B = `mm_${"b".repeat(32)}`;
const TOKEN_C = `mm_${"c".repeat(32)}`;

interface ContentItem {
  type: string;
  text?: string;
}

interface ToolCallResult {
  content?: ContentItem[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface RpcBody {
  jsonrpc?: string;
  id?: unknown;
  result?: ToolCallResult & { tools?: unknown };
  error?: { code?: number; message?: string };
}

function seed() {
  fakeSupabase.reset();
  fakeSupabase.seed("mcp_tokens", [
    {
      id: "token-a",
      owner_id: OWNER_A,
      scope: "write",
      name: "token-a",
      revoked_at: null,
      token_hash: sha256Hex(TOKEN_A),
    },
    {
      id: "token-b",
      owner_id: OWNER_B,
      scope: "write",
      name: "token-b",
      revoked_at: null,
      token_hash: sha256Hex(TOKEN_B),
    },
    {
      id: "token-c",
      owner_id: OWNER_C,
      scope: "write",
      name: "token-c",
      revoked_at: null,
      token_hash: sha256Hex(TOKEN_C),
    },
  ]);

  fakeSupabase.seed("accounts", [
    {
      id: "acc-a1",
      owner_id: OWNER_A,
      name: "Caixa A",
      kind: "cash",
      card_mask: null,
      usable: true,
      outside_balance: false,
      opening_cents: 100000,
      is_active: true,
    },
    {
      id: "acc-b1",
      owner_id: OWNER_B,
      name: "Carteira B",
      kind: "cash",
      card_mask: null,
      usable: true,
      outside_balance: false,
      opening_cents: 7000,
      is_active: true,
    },
  ]);

  fakeSupabase.seed("categories", [
    { id: "cat-a1", owner_id: OWNER_A, name: "Mercado A", direction: "out" },
    { id: "cat-b1", owner_id: OWNER_B, name: "Lazer B", direction: "out" },
  ]);

  fakeSupabase.seed("transactions", [
    {
      id: "txn-a1",
      owner_id: OWNER_A,
      occurred_on: "2026-12-10",
      account_id: "acc-a1",
      category_id: "cat-a1",
      direction: "out",
      amount_cents: 5000,
      description: "Mercado A",
      detail: null,
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
      source: "manual",
      external_hash: null,
    },
    {
      id: "txn-a2",
      owner_id: OWNER_A,
      occurred_on: "2026-12-05",
      account_id: "acc-a1",
      category_id: null,
      direction: "in",
      amount_cents: 10000,
      description: "Depósito A",
      detail: null,
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
      source: "manual",
      external_hash: null,
    },
    {
      id: "txn-b1",
      owner_id: OWNER_B,
      occurred_on: "2026-12-11",
      account_id: "acc-b1",
      category_id: "cat-b1",
      direction: "out",
      amount_cents: 1000,
      description: "Mercado B",
      detail: null,
      is_refund: false,
      refund_of_id: null,
      transfer_id: null,
      source: "manual",
      external_hash: null,
    },
  ]);

  const bill = (row: Row): Row => ({
    kind: "pagar",
    amount_min_cents: 0,
    amount_max_cents: 0,
    precision: "exact",
    due_on: "2026-12-20",
    status: "aberto",
    recurrence: "none",
    source: "manual",
    note: null,
    priority: 2,
    paid_transaction_id: null,
    ...row,
  });

  fakeSupabase.seed("bills", [
    bill({
      id: "bill-a1",
      owner_id: OWNER_A,
      description: "Aluguel A",
      kind: "pagar",
      amount_min_cents: 120000,
      amount_max_cents: 120000,
      priority: 1,
    }),
    bill({
      id: "salario-31",
      owner_id: OWNER_A,
      description: "Salário A",
      kind: "receber",
      amount_min_cents: 242293,
      amount_max_cents: 242293,
      due_on: "2026-12-31",
      priority: 2,
    }),
    bill({
      id: "bill-b1",
      owner_id: OWNER_B,
      description: "Internet B",
      amount_min_cents: 9990,
      amount_max_cents: 9990,
      due_on: "2026-12-15",
    }),
  ]);

  fakeSupabase.seed("budgets", [
    {
      id: "budget-a1",
      owner_id: OWNER_A,
      category_id: "cat-a1",
      month: "2026-11-01",
      amount_cents: 40000,
      note: "A nov",
    },
    {
      id: "budget-b1",
      owner_id: OWNER_B,
      category_id: null,
      month: "2026-11-01",
      amount_cents: 90000,
      note: "B geral",
    },
  ]);
}

async function mcpPost(
  token: string,
  body: Record<string, unknown>,
): Promise<{ status: number; headers: Headers; rpc: RpcBody }> {
  const res = await handleMcpRequest(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    }),
  );
  const contentType = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let rpc: RpcBody = {};
  if (contentType.includes("text/event-stream")) {
    const line = text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part.startsWith("data:"));
    if (line) rpc = JSON.parse(line.slice(5).trim()) as RpcBody;
  } else if (text.length > 0) {
    rpc = JSON.parse(text) as RpcBody;
  }
  return { status: res.status, headers: res.headers, rpc };
}

async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: number; result: ToolCallResult | undefined }> {
  const out = await mcpPost(token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return { status: out.status, result: out.rpc.result };
}

function payloadOf(result: ToolCallResult | undefined): Record<string, unknown> {
  if (!result) return {};
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.find((item) => item.type === "text")?.text ?? "";
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { text };
  }
}

function tableRows(table: string): Row[] {
  return fakeSupabase.db[table] ?? [];
}

describe("MCP multi-tenant isolation (2nd user, real handler + service_role sources)", () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-supabase.local";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "fake-service-role-key";
    seed();
  });

  afterAll(() => {
    fakeSupabase.reset();
  });

  it("read tools: token B only sees B data and never A data", async () => {
    // --- get_balance
    const balB = await callTool(TOKEN_B, "get_balance", { date: "2026-12-24" });
    expect(balB.status).toBe(200);
    expect(balB.result?.isError).toBeFalsy();
    const balanceB = payloadOf(balB.result);
    expect(balanceB.availableCents).toBe(6000); // 7000 opening - 1000 out
    expect(JSON.stringify(balanceB)).not.toContain("Caixa A");
    expect(JSON.stringify(balanceB)).not.toContain("Mercado A");

    // owner A still sees its own numbers (positive control)
    const balA = await callTool(TOKEN_A, "get_balance", { date: "2026-12-24" });
    const balanceA = payloadOf(balA.result);
    expect(balanceA.availableCents).toBe(105000); // 100000 + 10000 - 5000
    expect(JSON.stringify(balanceA)).toContain("Caixa A");

    // --- list_transactions
    const txB = await callTool(TOKEN_B, "list_transactions", {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    const txPayloadB = payloadOf(txB.result);
    expect(txPayloadB.count).toBe(1);
    expect(JSON.stringify(txPayloadB)).toContain("txn-b1");
    expect(JSON.stringify(txPayloadB)).not.toContain("txn-a1");
    expect(JSON.stringify(txPayloadB)).not.toContain("txn-a2");

    // --- export_transactions (CSV) — B's CSV carries only B's rows
    const csvB = await callTool(TOKEN_B, "export_transactions", {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(csvB.status).toBe(200);
    expect(csvB.result?.isError).toBeFalsy();
    const csvTextB =
      csvB.result?.content?.find((item) => item.type === "text")?.text ?? "";
    expect(csvTextB).toContain(";txn-b1");
    expect(csvTextB).not.toContain("txn-a1");
    expect(csvTextB).not.toContain("txn-a2");
    expect(csvTextB).not.toContain("Caixa A");
    expect(csvB.result?.structuredContent?.count).toBe(1);

    // A's CSV still has A's rows (positive control) and no B rows
    const csvA = await callTool(TOKEN_A, "export_transactions", {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    const csvTextA =
      csvA.result?.content?.find((item) => item.type === "text")?.text ?? "";
    expect(csvTextA).toContain(";txn-a1");
    expect(csvTextA).toContain(";txn-a2");
    expect(csvTextA).not.toContain("txn-b1");

    // B cannot resolve bill_id from A (unknown for B → error, no leaked rows)
    const billFilterB = await callTool(TOKEN_B, "list_transactions", {
      from: "2026-12-01",
      to: "2026-12-31",
      bill_id: "bill-a1",
    });
    expect(billFilterB.result?.isError).toBe(true);
    expect(JSON.stringify(billFilterB.result)).not.toContain("txn-a1");

    // --- list_bills
    const billsB = await callTool(TOKEN_B, "list_bills", {});
    const billsPayloadB = payloadOf(billsB.result);
    expect(billsPayloadB.count).toBe(1);
    expect(JSON.stringify(billsPayloadB)).toContain("bill-b1");
    expect(JSON.stringify(billsPayloadB)).not.toContain("bill-a1");
    expect(JSON.stringify(billsPayloadB)).not.toContain("salario-31");

    // --- get_realized
    const realB = await callTool(TOKEN_B, "get_realized", {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    const realizedB = payloadOf(realB.result);
    expect(realizedB.exitsCents).toBe(1000);
    expect(realizedB.entriesCents).toBe(0);
    expect(realizedB.netCents).toBe(-1000);
    expect(realizedB.consideredCount).toBe(1);

    // --- get_forecast (touches accounts, transactions, bills and salary)
    const forecastB = await callTool(TOKEN_B, "get_forecast", {
      as_of: "2026-12-24",
      to: "2026-12-31",
    });
    expect(forecastB.status).toBe(200);
    expect(forecastB.result?.isError).toBeFalsy();
    const forecastPayloadB = payloadOf(forecastB.result);
    const forecastJsonB = JSON.stringify(forecastPayloadB);
    expect(forecastJsonB).not.toContain("Caixa A");
    expect(forecastJsonB).not.toContain("Aluguel A");
    expect(forecastJsonB).not.toContain("Salário A");
    expect(forecastJsonB).not.toContain("salario-31");
    expect(typeof forecastPayloadB.dinheiroFinalCents).toBe("number");

    // owner A's forecast does carry its own bills/salary (proves the tool ran)
    const forecastA = await callTool(TOKEN_A, "get_forecast", {
      as_of: "2026-12-24",
      to: "2026-12-31",
    });
    expect(JSON.stringify(payloadOf(forecastA.result))).toContain("Salário líquido");
  });

  it("write tools: B cannot touch A rows and idempotency is scoped per owner", async () => {
    // A creates a transaction (baseline + idempotency row)
    const createdA = await callTool(TOKEN_A, "create_transaction", {
      occurred_on: "2026-12-12",
      account_id: "acc-a1",
      direction: "out",
      amount_cents: 1234,
      description: "Compra exclusiva A",
      idempotency_key: "owner-a-key-0001",
    });
    expect(createdA.result?.isError).toBeFalsy();
    const aTxn = payloadOf(createdA.result).transaction as { id: string };
    expect(typeof aTxn.id).toBe("string");

    // B cannot update A's transaction by id
    const updB = await callTool(TOKEN_B, "update_transaction", {
      id: aTxn.id,
      description: "hacked by B",
      idempotency_key: "owner-b-key-0001",
    });
    expect(updB.result?.isError).toBe(true);
    const aRowAfterUpdate = tableRows("transactions").find(
      (row) => row.id === aTxn.id && row.owner_id === OWNER_A,
    );
    expect(aRowAfterUpdate?.description).toBe("Compra exclusiva A");

    // B cannot delete A's transaction by id
    const delB = await callTool(TOKEN_B, "delete_transaction", {
      id: aTxn.id,
      idempotency_key: "owner-b-key-0002",
    });
    expect(delB.result?.isError).toBe(true);
    expect(
      tableRows("transactions").some(
        (row) => row.id === aTxn.id && row.owner_id === OWNER_A,
      ),
    ).toBe(true);

    // B cannot mark A's bill as paid
    const payB = await callTool(TOKEN_B, "mark_bill_paid", {
      bill_id: "bill-a1",
      paid_on: "2026-12-24",
      idempotency_key: "owner-b-key-0003",
    });
    expect(payB.result?.isError).toBe(true);
    const aBill = tableRows("bills").find(
      (row) => row.id === "bill-a1" && row.owner_id === OWNER_A,
    );
    expect(aBill?.status).toBe("aberto");
    expect(aBill?.paid_transaction_id).toBeNull();

    // B cannot create a transfer from A's account
    const transferB = await callTool(TOKEN_B, "create_transfer", {
      from_account_id: "acc-a1",
      to_account_id: "acc-b1",
      amount_cents: 500,
      occurred_on: "2026-12-13",
      idempotency_key: "owner-b-key-0004",
    });
    expect(transferB.result?.isError).toBe(true);
    expect(tableRows("transfers")).toHaveLength(0);

    // B cannot link a refund using A's transaction ids
    const linkB = await callTool(TOKEN_B, "link_refund", {
      refund_id: "txn-a2",
      purchase_id: "txn-a1",
      idempotency_key: "owner-b-key-0005",
    });
    expect(linkB.result?.isError).toBe(true);
    const aRefundRow = tableRows("transactions").find((row) => row.id === "txn-a2");
    expect(aRefundRow?.refund_of_id).toBeNull();

    // B upserting a bill with A's bill id writes ONLY a B-owned row (composite PK)
    const upsertB = await callTool(TOKEN_B, "upsert_bill", {
      id: "bill-a1",
      kind: "pagar",
      description: "B seqüestrou o id",
      amount_min_cents: 100,
      amount_max_cents: 100,
      precision: "exact",
      status: "aberto",
      recurrence: "none",
      priority: 1,
      idempotency_key: "owner-b-key-0006",
    });
    expect(upsertB.result?.isError).toBeFalsy();
    const aBillAfter = tableRows("bills").find(
      (row) => row.id === "bill-a1" && row.owner_id === OWNER_A,
    );
    const bBillCreated = tableRows("bills").find(
      (row) => row.id === "bill-a1" && row.owner_id === OWNER_B,
    );
    expect(aBillAfter?.description).toBe("Aluguel A");
    expect(bBillCreated?.description).toBe("B seqüestrou o id");

    // Idempotency store lookup for B with A's key returns nothing
    const store = createSupabaseIdempotencyStore(
      fakeSupabase.client as unknown as SupabaseClient,
    );
    expect(
      await store.find(OWNER_A, "create_transaction", "owner-a-key-0001"),
    ).not.toBeNull();
    expect(
      await store.find(OWNER_B, "create_transaction", "owner-a-key-0001"),
    ).toBeNull();

    // B reusing A's idempotency_key with A's payload FAILS (A's account is not
    // visible; A's stored result is NOT replayed)
    const replayAttempt = await callTool(TOKEN_B, "create_transaction", {
      occurred_on: "2026-12-12",
      account_id: "acc-a1",
      direction: "out",
      amount_cents: 1234,
      description: "Compra exclusiva A",
      idempotency_key: "owner-a-key-0001",
    });
    expect(replayAttempt.result?.isError).toBe(true);

    // B reusing the same key with its OWN valid payload succeeds as a new claim
    const createdB = await callTool(TOKEN_B, "create_transaction", {
      occurred_on: "2026-12-12",
      account_id: "acc-b1",
      direction: "out",
      amount_cents: 321,
      description: "Compra B com chave repetida",
      idempotency_key: "owner-a-key-0001",
    });
    expect(createdB.result?.isError).toBeFalsy();
    const payloadCreatedB = payloadOf(createdB.result);
    const bTxn = payloadCreatedB.transaction as { id: string; ownerId?: string };
    expect(bTxn.id).not.toBe(aTxn.id);
    expect(JSON.stringify(payloadCreatedB)).toContain("Compra B com chave repetida");
    const bRow = tableRows("transactions").find((row) => row.id === bTxn.id);
    expect(bRow?.owner_id).toBe(OWNER_B);

    // Both owners hold a separate mcp_idempotency row for the same key
    const idemRows = tableRows("mcp_idempotency").filter(
      (row) =>
        row.tool === "create_transaction" && row.idempotency_key === "owner-a-key-0001",
    );
    expect(idemRows.map((row) => row.owner_id).sort()).toEqual([OWNER_A, OWNER_B].sort());
    expect(idemRows.every((row) => row.status === "done")).toBe(true);

    // A's own row was never mutated by B's writes
    expect(aRowAfterUpdate?.amount_cents).toBe(1234);
  });

  it("budget tools: owner-scoped read/write, in-place upsert, dry_run no-op, 409 conflict", async () => {
    // A upserts a category budget in 2026-12
    const upA = await callTool(TOKEN_A, "upsert_budget", {
      category_id: "cat-a1",
      month: "2026-12",
      amount_cents: 50000,
      idempotency_key: "budget-a-key-0001",
    });
    expect(upA.status).toBe(200);
    expect(upA.result?.isError).toBeFalsy();
    const aBudget = payloadOf(upA.result).budget as {
      id: string;
      amountCents: number;
      month: string;
      categoryName: string;
    };
    expect(aBudget.amountCents).toBe(50000);
    expect(aBudget.month).toBe("2026-12");
    expect(aBudget.categoryName).toBe("Mercado A");
    expect(tableRows("budgets").find((row) => row.id === aBudget.id)?.owner_id).toBe(
      OWNER_A,
    );

    // get_budget by month + category returns it (A only)
    const getA = await callTool(TOKEN_A, "get_budget", {
      month: "2026-12",
      category_id: "cat-a1",
    });
    expect(getA.result?.isError).toBeFalsy();
    expect(payloadOf(getA.result).budget).toMatchObject({
      id: aBudget.id,
      amountCents: 50000,
      categoryName: "Mercado A",
    });

    // same (owner, category, month) updates in place, no duplicate row
    const upA2 = await callTool(TOKEN_A, "upsert_budget", {
      category_id: "cat-a1",
      month: "2026-12",
      amount_cents: 70000,
      idempotency_key: "budget-a-key-0002",
    });
    expect(upA2.result?.isError).toBeFalsy();
    expect(payloadOf(upA2.result).action).toBe("update");
    expect(payloadOf(upA2.result).budget).toMatchObject({
      id: aBudget.id,
      amountCents: 70000,
    });
    expect(
      tableRows("budgets").filter(
        (row) =>
          row.owner_id === OWNER_A &&
          row.month === "2026-12-01" &&
          row.category_id === "cat-a1",
      ),
    ).toHaveLength(1);

    // dry_run:true previews and persists nothing
    const dry = await callTool(TOKEN_A, "upsert_budget", {
      category_id: "cat-a1",
      month: "2027-01",
      amount_cents: 12345,
      idempotency_key: "budget-a-dry-0001",
      dry_run: true,
    });
    expect(dry.result?.isError).toBeFalsy();
    expect(payloadOf(dry.result).dryRun).toBe(true);
    expect(tableRows("budgets").some((row) => row.month === "2027-01-01")).toBe(false);

    // B cannot read A's budget (by key or id); A cannot read B's budget
    const bReadA = await callTool(TOKEN_B, "get_budget", {
      month: "2026-12",
      category_id: "cat-a1",
    });
    expect(bReadA.result?.isError).toBe(true);
    const bReadAId = await callTool(TOKEN_B, "get_budget", { id: aBudget.id });
    expect(bReadAId.result?.isError).toBe(true);
    const aReadB = await callTool(TOKEN_A, "get_budget", { id: "budget-b1" });
    expect(aReadB.result?.isError).toBe(true);

    // list_budgets is scoped per owner (A never sees B rows and vice-versa)
    const listA = payloadOf((await callTool(TOKEN_A, "list_budgets", {})).result);
    const listB = payloadOf((await callTool(TOKEN_B, "list_budgets", {})).result);
    const jsonA = JSON.stringify(listA);
    const jsonB = JSON.stringify(listB);
    expect(jsonA).toContain(aBudget.id);
    expect(jsonA).toContain("budget-a1");
    expect(jsonA).not.toContain("budget-b1");
    expect(jsonB).toContain("budget-b1");
    expect(jsonB).not.toContain(aBudget.id);
    expect(jsonB).not.toContain("budget-a1");

    // B cannot reference A's category nor overwrite A's budget id
    const bUpsertA = await callTool(TOKEN_B, "upsert_budget", {
      id: aBudget.id,
      category_id: "cat-a1",
      month: "2026-12",
      amount_cents: 1,
      idempotency_key: "budget-b-key-0001",
    });
    expect(bUpsertA.result?.isError).toBe(true);
    expect(
      tableRows("budgets").find(
        (row) => row.id === aBudget.id && row.owner_id === OWNER_A,
      )?.amount_cents,
    ).toBe(70000);

    // B creates its own general budget for the same month (category_id null)
    const bGen = await callTool(TOKEN_B, "upsert_budget", {
      month: "2026-12",
      amount_cents: 30000,
      idempotency_key: "budget-b-key-0002",
    });
    expect(bGen.result?.isError).toBeFalsy();
    expect(payloadOf(bGen.result).budget).toMatchObject({
      categoryId: null,
      categoryName: null,
      amountCents: 30000,
    });
    // A's row untouched
    expect(
      tableRows("budgets").find(
        (row) => row.id === aBudget.id && row.owner_id === OWNER_A,
      )?.amount_cents,
    ).toBe(70000);

    // same idempotency_key with a different payload -> HTTP 409 (JSON-RPC -32009)
    const conflict = await callTool(TOKEN_A, "upsert_budget", {
      category_id: "cat-a1",
      month: "2026-12",
      amount_cents: 99999,
      idempotency_key: "budget-a-key-0001",
    });
    expect(conflict.status).toBe(409);
    expect(
      tableRows("budgets").find(
        (row) => row.id === aBudget.id && row.owner_id === OWNER_A,
      )?.amount_cents,
    ).toBe(70000);

    // replay with the same payload + key returns the stored result (no new row)
    const before = tableRows("budgets").length;
    const replay = await callTool(TOKEN_A, "upsert_budget", {
      category_id: "cat-a1",
      month: "2026-12",
      amount_cents: 50000,
      idempotency_key: "budget-a-key-0001",
    });
    expect(replay.status).toBe(200);
    expect(payloadOf(replay.result).budget).toMatchObject({
      id: aBudget.id,
      amountCents: 50000,
    });
    expect(tableRows("budgets").length).toBe(before);
  });

  it("accounts: list/upsert/delete are owner-scoped; B cannot touch A's account", async () => {
    // A creates an account through MCP
    const created = await callTool(TOKEN_A, "upsert_account", {
      name: "Conta MCP A",
      kind: "bank",
      opening_cents: 5000,
      idempotency_key: "owner-a-acc-0001",
    });
    expect(created.status).toBe(200);
    expect(created.result?.isError).toBeFalsy();
    const createdPayload = payloadOf(created.result);
    const accountA = createdPayload.account as { id: string };
    expect(createdPayload.created).toBe(true);
    expect(
      tableRows("accounts").some(
        (row) => row.id === accountA.id && row.owner_id === OWNER_A,
      ),
    ).toBe(true);

    // A list_accounts shows the new account with the domain balance
    const listA = await callTool(TOKEN_A, "list_accounts", { date: "2026-12-24" });
    expect(listA.result?.isError).toBeFalsy();
    const rowsA = payloadOf(listA.result).accounts as {
      id: string;
      balanceCents: number;
      bucket: string;
    }[];
    expect(rowsA.find((row) => row.id === accountA.id)).toMatchObject({
      balanceCents: 5000,
      bucket: "available",
    });
    expect(rowsA.some((row) => row.id === "acc-a1")).toBe(true);

    // B list_accounts never sees A's accounts
    const listB = await callTool(TOKEN_B, "list_accounts", { date: "2026-12-24" });
    const jsonB = JSON.stringify(payloadOf(listB.result));
    expect(jsonB).not.toContain("Conta MCP A");
    expect(jsonB).not.toContain("Caixa A");
    expect(jsonB).toContain("Carteira B");

    // B cannot edit A's account by id
    const editB = await callTool(TOKEN_B, "upsert_account", {
      id: accountA.id,
      name: "Hackeada por B",
      kind: "cash",
      idempotency_key: "owner-b-acc-0001",
    });
    expect(editB.result?.isError).toBe(true);
    expect(tableRows("accounts").find((row) => row.id === accountA.id)?.name).toBe(
      "Conta MCP A",
    );

    // B cannot delete A's account
    const delB = await callTool(TOKEN_B, "delete_account", {
      account_id: accountA.id,
      idempotency_key: "owner-b-acc-0002",
    });
    expect(delB.result?.isError).toBe(true);
    expect(
      tableRows("accounts").some(
        (row) => row.id === accountA.id && row.owner_id === OWNER_A,
      ),
    ).toBe(true);

    // A edits its own account (name + kind + flags + opening)
    const editA = await callTool(TOKEN_A, "upsert_account", {
      id: accountA.id,
      name: "Conta MCP A (editada)",
      kind: "liquidity",
      usable: false,
      outside_balance: true,
      opening_cents: 8000,
      idempotency_key: "owner-a-acc-0002",
    });
    expect(editA.result?.isError).toBeFalsy();
    expect(tableRows("accounts").find((row) => row.id === accountA.id)).toMatchObject({
      owner_id: OWNER_A,
      name: "Conta MCP A (editada)",
      kind: "liquidity",
      usable: false,
      outside_balance: true,
      opening_cents: 8000,
    });

    // A cannot delete an account that has a transaction
    const txnA = await callTool(TOKEN_A, "create_transaction", {
      occurred_on: "2026-12-15",
      account_id: accountA.id,
      direction: "out",
      amount_cents: 1000,
      description: "Compra na conta MCP A",
      idempotency_key: "owner-a-acc-0003",
    });
    expect(txnA.result?.isError).toBeFalsy();
    const blockedA = await callTool(TOKEN_A, "delete_account", {
      account_id: accountA.id,
      idempotency_key: "owner-a-acc-0004",
    });
    expect(blockedA.result?.isError).toBe(true);
    const blockedText = JSON.stringify(blockedA.result);
    expect(blockedText).toContain("delete_account bloqueado");
    expect(blockedText).toContain("1 lançamento");
    expect(
      tableRows("accounts").some(
        (row) => row.id === accountA.id && row.owner_id === OWNER_A,
      ),
    ).toBe(true);

    // dry_run:true creates nothing
    const dryA = await callTool(TOKEN_A, "upsert_account", {
      name: "Conta MCP dry",
      kind: "cash",
      opening_cents: 100,
      dry_run: true,
      idempotency_key: "owner-a-acc-0005",
    });
    expect(dryA.result?.isError).toBeFalsy();
    expect(payloadOf(dryA.result).dryRun).toBe(true);
    expect(tableRows("accounts").some((row) => row.name === "Conta MCP dry")).toBe(false);

    // A deletes an empty account
    const emptyCreate = await callTool(TOKEN_A, "upsert_account", {
      name: "Conta MCP vazia",
      kind: "cash",
      idempotency_key: "owner-a-acc-0006",
    });
    const emptyId = (payloadOf(emptyCreate.result).account as { id: string }).id;
    const delA = await callTool(TOKEN_A, "delete_account", {
      account_id: emptyId,
      idempotency_key: "owner-a-acc-0007",
    });
    expect(delA.result?.isError).toBeFalsy();
    expect(tableRows("accounts").some((row) => row.id === emptyId)).toBe(false);
  });

  it("audit_log: each row belongs to the token owner; B's audit view excludes A", async () => {
    const auditRows = tableRows("audit_log");
    expect(auditRows.length).toBeGreaterThan(0);

    for (const row of auditRows) {
      expect([OWNER_A, OWNER_B]).toContain(row.owner_id);
    }

    const aAudit = auditRows.filter((row) => row.owner_id === OWNER_A);
    const bAudit = auditRows.filter((row) => row.owner_id === OWNER_B);
    expect(aAudit.length).toBeGreaterThan(0);
    expect(bAudit.length).toBeGreaterThan(0);

    // A's successful create is recorded under A only
    expect(
      aAudit.some((row) => row.tool === "create_transaction" && row.ok === true),
    ).toBe(true);
    // B's audit rows never record A's successful create (B's own create shares
    // the tool name but has a B-owned row; ids prove the split)
    const aCreateIds = new Set(aAudit.map((row) => row.id));
    expect(bAudit.some((row) => aCreateIds.has(row.id))).toBe(false);

    // The owner-scoped read helper returns only B's rows
    const viewB = await listRecentAudit(
      fakeSupabase.client as unknown as SupabaseClient,
      OWNER_B,
      50,
    );
    expect(viewB.ok).toBe(true);
    if (viewB.ok) {
      expect(viewB.rows.length).toBe(bAudit.length);
      const bRowIds = new Set(bAudit.map((row) => Number(row.id)));
      expect(viewB.rows.every((row) => bRowIds.has(row.id))).toBe(true);
    }
  });
});

describe("MCP /api/mcp rate limit (120 req / 60 s per token)", () => {
  const T0 = new Date("2026-12-24T12:00:00.000Z");

  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-supabase.local";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "fake-service-role-key";
    seed();
  });

  beforeEach(() => {
    resetRateLimits();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  });

  afterAll(() => {
    vi.useRealTimers();
    fakeSupabase.reset();
  });

  const toolsList = { jsonrpc: "2.0", id: 1, method: "tools/list" };

  it("121st request in the window -> HTTP 429 JSON-RPC -32002; recovers after 60s; other tokens unaffected", async () => {
    for (let i = 0; i < 120; i += 1) {
      const res = await mcpPost(TOKEN_C, toolsList);
      expect(res.status).toBe(200);
    }

    const blocked = await mcpPost(TOKEN_C, toolsList);
    expect(blocked.status).toBe(429);
    expect(blocked.rpc.error?.code).toBe(RATE_LIMITED_ERROR_CODE);
    expect(blocked.rpc.error?.code).toBe(-32002);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

    // Another token still has its own budget
    const otherToken = await mcpPost(TOKEN_B, toolsList);
    expect(otherToken.status).toBe(200);

    // After the 60 s window the same token works again
    vi.setSystemTime(new Date(T0.getTime() + 60_001));
    const recovered = await mcpPost(TOKEN_C, toolsList);
    expect(recovered.status).toBe(200);
  });
});
