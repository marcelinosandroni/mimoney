/**
 * MIMONEY-MCP-04 — financial CRUD completion on `/api/mcp`:
 *   - delete_bill (write): blocks paid bills, dry_run, idempotency 409;
 *   - list_transfers (read): owner's transfers with both legs;
 *   - delete_transfer (write): atomic removal of header + both legs;
 *   - list_import_batches (read): import batches + reconciliation status.
 *
 * Runs the REAL handler, the REAL tool registry and the REAL Supabase sources
 * with only `supabaseAdmin` swapped for the in-memory fake (no implicit owner
 * filtering — see helpers/fake-supabase.ts). Every new tool is exercised by a
 * second owner (B) to prove owner scoping.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase/admin", async () => {
  const { fakeSupabase } = await import("./helpers/fake-supabase");
  return { supabaseAdmin: fakeSupabase.client };
});

import { fakeSupabase, type Row } from "./helpers/fake-supabase";

const { sha256Hex } = await import("@/lib/mcp/auth");
const { handleMcpRequest } = await import("@/lib/mcp/handler");
const { resetRateLimits } = await import("@/lib/server/rate-limit");

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const TOKEN_A = `mm_${"a".repeat(32)}`;
const TOKEN_B = `mm_${"b".repeat(32)}`;
const TOKEN_A_READ = `mm_${"r".repeat(32)}`;

const ACC_A_CAIXA = "aaaaaaaa-0000-4000-8000-000000000001";
const ACC_A_BANCO = "aaaaaaaa-0000-4000-8000-000000000002";
const ACC_B_CAIXA = "bbbbbbbb-0000-4000-8000-000000000001";
const CAT_A1 = "cccccccc-0000-4000-8000-000000000001";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CAIXA_CSV = readFileSync(
  resolve(REPO_ROOT, "tests/fixtures/financeiro/extrato-2026-12.csv"),
  "utf8",
);
const CAIXA_CSV_BASE64 = Buffer.from(CAIXA_CSV, "utf8").toString("base64");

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
      id: "token-a-read",
      owner_id: OWNER_A,
      scope: "read",
      name: "token-a-read",
      revoked_at: null,
      token_hash: sha256Hex(TOKEN_A_READ),
    },
  ]);

  fakeSupabase.seed("accounts", [
    {
      id: ACC_A_CAIXA,
      owner_id: OWNER_A,
      name: "Caixa",
      kind: "cash",
      card_mask: null,
      usable: true,
      outside_balance: false,
      opening_cents: 100000,
      is_active: true,
    },
    {
      id: ACC_A_BANCO,
      owner_id: OWNER_A,
      name: "Banco A",
      kind: "bank",
      card_mask: null,
      usable: true,
      outside_balance: false,
      opening_cents: 50000,
      is_active: true,
    },
    {
      id: ACC_B_CAIXA,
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
    { id: CAT_A1, owner_id: OWNER_A, name: "Mercado A", direction: "out" },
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
      amount_min_cents: 120000,
      amount_max_cents: 120000,
      priority: 1,
    }),
    bill({
      id: "bill-a2",
      owner_id: OWNER_A,
      description: "Internet A",
      amount_min_cents: 5000,
      amount_max_cents: 5000,
      due_on: "2026-12-22",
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
}

async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: number; result: ToolCallResult | undefined; rpc: RpcBody }> {
  const res = await handleMcpRequest(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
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
  return { status: res.status, result: rpc.result, rpc };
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

function errorText(result: ToolCallResult | undefined): string {
  return result?.content?.find((item) => item.type === "text")?.text ?? "";
}

function tableRows(table: string): Row[] {
  return fakeSupabase.db[table] ?? [];
}

function componentBalance(payload: Record<string, unknown>, accountId: string): number {
  const components = (payload.components ?? []) as Array<Record<string, unknown>>;
  const line = components.find((entry) => entry.accountId === accountId);
  if (!line) throw new Error(`account ${accountId} missing from balance components`);
  return line.balanceCents as number;
}

describe("MIMONEY-MCP-04 — delete_bill / list_transfers / delete_transfer / list_import_batches", () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-supabase.local";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "fake-service-role-key";
  });

  beforeEach(() => {
    seed();
    resetRateLimits();
  });

  afterAll(() => {
    fakeSupabase.reset();
  });

  it("delete_bill: read token gets 403 before validation", async () => {
    const res = await callTool(TOKEN_A_READ, "delete_bill", {
      bill_id: "bill-a2",
      idempotency_key: "del-bill-read-0001",
    });
    expect(res.status).toBe(403);
    expect(tableRows("bills").some((row) => row.id === "bill-a2")).toBe(true);
  });

  it("delete_bill: unpaid bill is removed and disappears from list_bills; dry_run and 409 work; B cannot delete A's bill", async () => {
    // dry_run previews without deleting
    const dry = await callTool(TOKEN_A, "delete_bill", {
      bill_id: "bill-a2",
      dry_run: true,
      idempotency_key: "del-bill-dry-0001",
    });
    expect(dry.status).toBe(200);
    expect(dry.result?.isError).toBeFalsy();
    const dryPayload = payloadOf(dry.result);
    expect(dryPayload.dryRun).toBe(true);
    expect(dryPayload.deleted).toBe(false);
    expect(dryPayload.id).toBe("bill-a2");
    expect(tableRows("bills").some((row) => row.id === "bill-a2")).toBe(true);

    // real delete
    const del = await callTool(TOKEN_A, "delete_bill", {
      bill_id: "bill-a2",
      idempotency_key: "del-bill-a2-0001",
    });
    expect(del.status).toBe(200);
    expect(del.result?.isError).toBeFalsy();
    const delPayload = payloadOf(del.result);
    expect(delPayload.deleted).toBe(true);
    expect(delPayload.id).toBe("bill-a2");
    expect(tableRows("bills").some((row) => row.id === "bill-a2")).toBe(false);

    // list_bills no longer returns it, but keeps bill-a1
    const list = await callTool(TOKEN_A, "list_bills", {});
    const listPayload = payloadOf(list.result);
    expect(JSON.stringify(listPayload)).not.toContain("bill-a2");
    expect(JSON.stringify(listPayload)).toContain("bill-a1");

    // replay with same key + same payload -> replayed response, no extra delete
    const replay = await callTool(TOKEN_A, "delete_bill", {
      bill_id: "bill-a2",
      idempotency_key: "del-bill-a2-0001",
    });
    expect(replay.status).toBe(200);
    expect(replay.result?.isError).toBeFalsy();
    expect(payloadOf(replay.result).deleted).toBe(true);

    // same key + different payload -> HTTP 409
    const conflict = await callTool(TOKEN_A, "delete_bill", {
      bill_id: "bill-a1",
      idempotency_key: "del-bill-a2-0001",
    });
    expect(conflict.status).toBe(409);
    expect(tableRows("bills").some((row) => row.id === "bill-a1")).toBe(true);

    // unknown bill -> clear error
    const missing = await callTool(TOKEN_A, "delete_bill", {
      bill_id: "bill-does-not-exist",
      idempotency_key: "del-bill-missing-0001",
    });
    expect(missing.status).toBe(200);
    expect(missing.result?.isError).toBe(true);
    expect(errorText(missing.result)).toContain("não encontrada");

    // B cannot delete A's bill (owner scoping) and A's bill stays
    const cross = await callTool(TOKEN_B, "delete_bill", {
      bill_id: "bill-a1",
      idempotency_key: "del-bill-b-cross-0001",
    });
    expect(cross.result?.isError).toBe(true);
    expect(errorText(cross.result)).toContain("não encontrada");
    expect(
      tableRows("bills").some((row) => row.id === "bill-a1" && row.owner_id === OWNER_A),
    ).toBe(true);
  });

  it("delete_bill: paid bill is blocked with a clear error and the row stays", async () => {
    const paid = await callTool(TOKEN_A, "mark_bill_paid", {
      bill_id: "bill-a1",
      paid_on: "2026-12-20",
      account_id: ACC_A_CAIXA,
      idempotency_key: "pay-bill-a1-0001",
    });
    expect(paid.status).toBe(200);
    expect(paid.result?.isError).toBeFalsy();
    const billAfterPay = tableRows("bills").find(
      (row) => row.id === "bill-a1" && row.owner_id === OWNER_A,
    );
    expect(billAfterPay?.status).toBe("pago");
    expect(billAfterPay?.paid_transaction_id).toBeTruthy();

    const del = await callTool(TOKEN_A, "delete_bill", {
      bill_id: "bill-a1",
      idempotency_key: "del-bill-paid-0001",
    });
    expect(del.result?.isError).toBe(true);
    const message = errorText(del.result);
    expect(message).toContain("paga");
    expect(message).toContain("lançamento vinculado");
    expect(message).toContain(String(billAfterPay?.paid_transaction_id));
    // bill still present
    expect(
      tableRows("bills").some((row) => row.id === "bill-a1" && row.owner_id === OWNER_A),
    ).toBe(true);
  });

  it("list_transfers + delete_transfer: shows both legs, removes pair atomically, balance returns; B is isolated", async () => {
    const balanceBefore = payloadOf(
      (await callTool(TOKEN_A, "get_balance", { date: "2026-12-24" })).result,
    );
    expect(balanceBefore.availableCents).toBe(150000);
    expect(componentBalance(balanceBefore, ACC_A_CAIXA)).toBe(100000);
    expect(componentBalance(balanceBefore, ACC_A_BANCO)).toBe(50000);

    const created = await callTool(TOKEN_A, "create_transfer", {
      from_account_id: ACC_A_CAIXA,
      to_account_id: ACC_A_BANCO,
      amount_cents: 2500,
      occurred_on: "2026-12-15",
      description: "Reserva do banco",
      kind: "internal",
      idempotency_key: "trf-a-0001-0001",
    });
    expect(created.status).toBe(200);
    expect(created.result?.isError).toBeFalsy();
    const transferRow = tableRows("transfers").find((row) => row.owner_id === OWNER_A);
    expect(transferRow).toBeTruthy();
    const transferId = String(transferRow?.id);

    // balance moves between accounts, total unchanged
    const balanceAfter = payloadOf(
      (await callTool(TOKEN_A, "get_balance", { date: "2026-12-24" })).result,
    );
    expect(balanceAfter.availableCents).toBe(150000);
    expect(componentBalance(balanceAfter, ACC_A_CAIXA)).toBe(97500);
    expect(componentBalance(balanceAfter, ACC_A_BANCO)).toBe(52500);

    // list_transfers shows the transfer with both legs
    const listed = await callTool(TOKEN_A, "list_transfers", {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(listed.status).toBe(200);
    expect(listed.result?.isError).toBeFalsy();
    const listedPayload = payloadOf(listed.result);
    expect(listedPayload.count).toBe(1);
    const transfers = listedPayload.transfers as Array<Record<string, unknown>>;
    const entry = transfers[0];
    if (!entry) throw new Error("expected one transfer in list_transfers");
    expect(entry.id).toBe(transferId);
    expect(entry.amountCents).toBe(2500);
    expect(entry.amountBrl).toBe("R$ 25,00");
    expect(entry.fromAccountId).toBe(ACC_A_CAIXA);
    expect(entry.toAccountId).toBe(ACC_A_BANCO);
    expect(entry.fromAccount).toBe("Caixa");
    expect(entry.toAccount).toBe("Banco A");
    expect(entry.kind).toBe("internal");
    const legs = entry.legs as Array<Record<string, unknown>>;
    expect(legs).toHaveLength(2);
    expect(legs.map((leg) => leg.direction).sort()).toEqual(["in", "out"]);
    expect(legs.every((leg) => leg.amountCents === 2500)).toBe(true);
    expect(legs.find((leg) => leg.direction === "out")?.accountId).toBe(ACC_A_CAIXA);
    expect(legs.find((leg) => leg.direction === "in")?.accountId).toBe(ACC_A_BANCO);
    expect(legs.find((leg) => leg.direction === "out")?.account).toBe("Caixa");
    expect(legs.find((leg) => leg.direction === "in")?.account).toBe("Banco A");

    // account filter (by name and by id) and period filter
    const byName = await callTool(TOKEN_A, "list_transfers", {
      from: "2026-12-01",
      to: "2026-12-31",
      account: "Caixa",
    });
    expect(payloadOf(byName.result).count).toBe(1);
    const byId = await callTool(TOKEN_A, "list_transfers", {
      from: "2026-12-01",
      to: "2026-12-31",
      account: ACC_A_BANCO,
    });
    expect(payloadOf(byId.result).count).toBe(1);
    const otherPeriod = await callTool(TOKEN_A, "list_transfers", {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(payloadOf(otherPeriod.result).count).toBe(0);

    // B sees none of A's transfers and cannot delete them
    const listedB = await callTool(TOKEN_B, "list_transfers", {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(payloadOf(listedB.result).count).toBe(0);
    expect(JSON.stringify(payloadOf(listedB.result))).not.toContain(transferId);

    const crossDelete = await callTool(TOKEN_B, "delete_transfer", {
      transfer_id: transferId,
      idempotency_key: "del-trf-b-cross-0001",
    });
    expect(crossDelete.result?.isError).toBe(true);
    expect(errorText(crossDelete.result)).toContain("não encontrada");
    expect(tableRows("transfers").some((row) => row.id === transferId)).toBe(true);
    expect(
      tableRows("transactions").filter((row) => row.transfer_id === transferId),
    ).toHaveLength(2);

    // dry_run previews without deleting
    const dry = await callTool(TOKEN_A, "delete_transfer", {
      transfer_id: transferId,
      dry_run: true,
      idempotency_key: "del-trf-dry-0001",
    });
    expect(dry.status).toBe(200);
    expect(dry.result?.isError).toBeFalsy();
    const dryPayload = payloadOf(dry.result);
    expect(dryPayload.dryRun).toBe(true);
    expect(dryPayload.deleted).toBe(false);
    expect(dryPayload.legsRemoved).toBe(2);
    expect(tableRows("transfers").some((row) => row.id === transferId)).toBe(true);
    expect(
      tableRows("transactions").filter((row) => row.transfer_id === transferId),
    ).toHaveLength(2);

    // real delete removes header + both legs and the balance goes back
    const del = await callTool(TOKEN_A, "delete_transfer", {
      transfer_id: transferId,
      idempotency_key: "del-trf-a-0001",
    });
    expect(del.status).toBe(200);
    expect(del.result?.isError).toBeFalsy();
    const delPayload = payloadOf(del.result);
    expect(delPayload.deleted).toBe(true);
    expect(delPayload.id).toBe(transferId);
    expect(delPayload.legsRemoved).toBe(2);
    expect(tableRows("transfers").some((row) => row.id === transferId)).toBe(false);
    expect(
      tableRows("transactions").filter((row) => row.transfer_id === transferId),
    ).toHaveLength(0);

    const listedAfter = await callTool(TOKEN_A, "list_transfers", {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(payloadOf(listedAfter.result).count).toBe(0);
    const balanceRestored = payloadOf(
      (await callTool(TOKEN_A, "get_balance", { date: "2026-12-24" })).result,
    );
    expect(balanceRestored.availableCents).toBe(150000);
    expect(componentBalance(balanceRestored, ACC_A_CAIXA)).toBe(100000);
    expect(componentBalance(balanceRestored, ACC_A_BANCO)).toBe(50000);

    // idempotency 409: same key, different payload
    const created2 = await callTool(TOKEN_A, "create_transfer", {
      from_account_id: ACC_A_CAIXA,
      to_account_id: ACC_A_BANCO,
      amount_cents: 1000,
      occurred_on: "2026-12-16",
      kind: "internal",
      idempotency_key: "trf-a-0002-0001",
    });
    expect(created2.result?.isError).toBeFalsy();
    const secondTransfer = tableRows("transfers").find(
      (row) => row.owner_id === OWNER_A && row.id !== transferId,
    );
    expect(secondTransfer).toBeTruthy();
    const conflict = await callTool(TOKEN_A, "delete_transfer", {
      transfer_id: String(secondTransfer?.id),
      idempotency_key: "del-trf-a-0001",
    });
    expect(conflict.status).toBe(409);
    expect(
      tableRows("transfers").some((row) => row.id === String(secondTransfer?.id)),
    ).toBe(true);
  });

  it("list_import_batches: returns the batch created by import_extrato with reconciliation status; B sees nothing", async () => {
    const imported = await callTool(TOKEN_A, "import_extrato", {
      kind: "caixa",
      csv_base64: CAIXA_CSV_BASE64,
      filename: "extrato-2026-12.csv",
      idempotency_key: "imp-caixa-0001",
    });
    expect(imported.status).toBe(200);
    expect(imported.result?.isError).toBeFalsy();
    const importPayload = payloadOf(imported.result);
    expect(importPayload.imported as number).toBeGreaterThan(0);
    const batchId = importPayload.batchId as string;
    expect(batchId).toBeTruthy();

    const listed = await callTool(TOKEN_A, "list_import_batches", {});
    expect(listed.status).toBe(200);
    expect(listed.result?.isError).toBeFalsy();
    const listedPayload = payloadOf(listed.result);
    expect(listedPayload.count).toBe(1);
    expect(listedPayload.totalCount).toBe(1);
    expect(listedPayload.hasMore).toBe(false);
    const batches = listedPayload.batches as Array<Record<string, unknown>>;
    const batch = batches[0];
    if (!batch) throw new Error("expected one import batch in list_import_batches");
    expect(batch.id).toBe(batchId);
    expect(batch.kind).toBe("caixa");
    expect(batch.filename).toBe("extrato-2026-12.csv");
    expect(batch.fileSha256).toBe(sha256Hex(CAIXA_CSV));
    expect(batch.lines).toBe(importPayload.lines);
    expect(batch.imported).toBe(importPayload.imported);
    expect(batch.duplicates).toBe(0);
    expect(batch.errorsCount).toBe(0);
    expect(batch.errors).toEqual([]);
    expect(batch.reconciliationStatus).toBe("ok");
    expect(batch.reconciliationErrors).toEqual([]);
    expect(typeof batch.createdAt).toBe("string");

    // kind filter
    const alelo = await callTool(TOKEN_A, "list_import_batches", { kind: "alelo" });
    expect(payloadOf(alelo.result).count).toBe(0);

    // B (second owner) does not see A's batch
    const listedB = await callTool(TOKEN_B, "list_import_batches", {});
    expect(listedB.status).toBe(200);
    expect(payloadOf(listedB.result).count).toBe(0);
    expect(JSON.stringify(payloadOf(listedB.result))).not.toContain(batchId);
  });
});
