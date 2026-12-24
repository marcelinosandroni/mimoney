import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { computeRealized } from "@/lib/domain/realized";
import { Bill } from "@/lib/domain/schemas";
import { createMemoryIdempotencyStore } from "@/lib/mcp/idempotency";
import type { ToolDefinition } from "@/lib/mcp/registry";
import {
  clearToolRegistry,
  listToolsForScope,
  registeredToolNames,
  type ToolContext,
} from "@/lib/mcp/registry";
import { registerBuiltinTools } from "@/lib/mcp/tools/register";
import {
  type BillWriteSource,
  buildWriteBillTools,
  type NewTransactionInput,
  type WriteAccount,
  type WriteTransaction,
} from "@/lib/mcp/tools/write-bills";

/**
 * TASK-4.3 — MCP write tools `upsert_bill`, `mark_bill_paid`, `link_refund`.
 *
 * Runs the real tools over an in-memory `BillWriteSource` that mirrors the
 * Supabase semantics (unique external_hash, guarded bill link, deterministic
 * recurrence id, refund_of_id update) and checks the realized domain reacts to
 * the pairing.
 */

const OWNER = "11111111-1111-4111-8111-111111111111";
const TOKEN = "44444444-4444-4444-8444-444444444444";
const CAIXA_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const C6_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab";
const CATEGORY_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PURCHASE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const REFUND_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
const OTHER_PURCHASE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccc03";

const WRITE_CONTEXT: ToolContext = { tokenId: TOKEN, ownerId: OWNER, scope: "write" };

// --------------------------------------------------------------- memory source

function makeMemorySource(seed?: {
  bills?: Bill[];
  transactions?: WriteTransaction[];
  accounts?: WriteAccount[];
}) {
  const accounts: WriteAccount[] = seed?.accounts ?? [
    {
      id: CAIXA_ID,
      name: "Caixa",
      kind: "cash",
      usable: true,
      outsideBalance: false,
      isActive: true,
    },
    {
      id: C6_ID,
      name: "C6",
      kind: "bank",
      usable: true,
      outsideBalance: false,
      isActive: true,
    },
  ];
  const bills = new Map<string, Bill>();
  for (const bill of seed?.bills ?? []) bills.set(bill.id, bill);
  const transactions: WriteTransaction[] = seed?.transactions ?? [];
  let seq = 0;

  const source: BillWriteSource & {
    bills: Map<string, Bill>;
    transactions: WriteTransaction[];
  } = {
    bills,
    transactions,
    async accounts() {
      return accounts.map((account) => ({ ...account }));
    },
    async getBill(_ownerId, billId) {
      const bill = bills.get(billId);
      return bill ? Bill.parse(bill) : null;
    },
    async insertBill(_ownerId, bill) {
      if (bills.has(bill.id)) throw new Error(`bills_pkey duplicate ${bill.id}`);
      bills.set(bill.id, Bill.parse(bill));
    },
    async updateBill(_ownerId, bill) {
      if (!bills.has(bill.id)) throw new Error(`bill ${bill.id} not found`);
      bills.set(bill.id, Bill.parse(bill));
    },
    async insertBillIfAbsent(_ownerId, bill) {
      if (!bills.has(bill.id)) bills.set(bill.id, Bill.parse(bill));
    },
    async getTransactions() {
      return transactions.map((row) => ({ ...row }));
    },
    async insertTransactionIdempotent(_ownerId, input: NewTransactionInput) {
      const existing = transactions.find(
        (row) => row.externalHash === input.externalHash,
      );
      if (existing) return { id: existing.id, alreadyExisted: true };
      seq += 1;
      const id = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
      transactions.push({
        id,
        occurredOn: input.occurredOn,
        accountId: input.accountId,
        direction: input.direction,
        amountCents: input.amountCents,
        categoryId: input.categoryId,
        description: input.description,
        detail: input.detail,
        isRefund: false,
        refundOfId: null,
        transferId: null,
        externalHash: input.externalHash,
        source: "manual",
      });
      return { id, alreadyExisted: false };
    },
    async deleteTransaction(_ownerId, transactionId) {
      const index = transactions.findIndex((row) => row.id === transactionId);
      if (index >= 0) transactions.splice(index, 1);
    },
    async linkBillPayment(_ownerId, billId, status, transactionId) {
      const bill = bills.get(billId);
      if (!bill || bill.paidTransactionId !== null) return false;
      bills.set(
        billId,
        Bill.parse({ ...bill, status, paidTransactionId: transactionId }),
      );
      return true;
    },
    async linkRefund(_ownerId, refundId, purchaseId) {
      const refund = transactions.find((row) => row.id === refundId);
      if (!refund) throw new Error(`refund ${refundId} not found`);
      refund.refundOfId = purchaseId;
    },
    async deleteBill(_ownerId, billId) {
      return bills.delete(billId);
    },
  };
  return source;
}

function makeTools(source: BillWriteSource) {
  const store = createMemoryIdempotencyStore();
  const tools = buildWriteBillTools(source, { store });
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const get = (name: string): ToolDefinition => {
    const tool = byName.get(name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool;
  };
  return { store, get };
}

function payloadOf(result: CallToolResult | undefined): Record<string, unknown> {
  if (!result) throw new Error("no result");
  const structured = result.structuredContent;
  if (structured && typeof structured === "object") {
    return structured as Record<string, unknown>;
  }
  const text = result.content.find((item) => item.type === "text");
  if (text?.type !== "text") throw new Error("no text content");
  return JSON.parse(text.text) as Record<string, unknown>;
}

function textOf(result: CallToolResult | undefined): string {
  if (!result) return "";
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function openBill(overrides: Partial<Bill> = {}): Bill {
  return Bill.parse({
    id: "energia",
    kind: "pagar",
    description: "Energia elétrica",
    amountMinCents: 40_000,
    amountMaxCents: 40_000,
    precision: "exact",
    dueOn: "2026-12-05",
    status: "aberto",
    recurrence: "none",
    source: null,
    note: null,
    priority: 2,
    paidTransactionId: null,
    ...overrides,
  });
}

function ledgerRow(overrides: Partial<WriteTransaction>): WriteTransaction {
  return {
    id: PURCHASE_ID,
    occurredOn: "2026-12-10",
    accountId: CAIXA_ID,
    direction: "out",
    amountCents: 10_000,
    categoryId: null,
    description: "Mercado",
    detail: null,
    isRefund: false,
    refundOfId: null,
    transferId: null,
    externalHash: null,
    source: "csv_import",
    ...overrides,
  };
}

// ----------------------------------------------------------------- upsert_bill

describe("upsert_bill", () => {
  const baseArgs = {
    kind: "pagar",
    description: "Energia elétrica",
    amount_min_cents: 40_000,
    amount_max_cents: 40_000,
    precision: "exact",
    due_on: "2026-12-05",
    status: "aberto",
    recurrence: "none",
    priority: 2,
  };

  it("creates a new bill and persists it", async () => {
    const source = makeMemorySource();
    const { get } = makeTools(source);
    const result = await get("upsert_bill").handler(
      { idempotency_key: "test-key-up-1", id: "energia", ...baseArgs },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload.created).toBe(true);
    expect(payload.updated).toBe(false);
    expect(payload.dryRun).toBe(false);
    const bill = source.bills.get("energia");
    expect(bill?.amountMaxCents).toBe(40_000);
    expect(bill?.dueOn).toBe("2026-12-05");
  });

  it("updates an existing bill preserving paid_transaction_id", async () => {
    const source = makeMemorySource({
      bills: [openBill({ paidTransactionId: "00000000-0000-4000-8000-000000000099" })],
    });
    const { get } = makeTools(source);
    const result = await get("upsert_bill").handler(
      {
        idempotency_key: "test-key-up-2",
        id: "energia",
        ...baseArgs,
        description: "Energia elétrica + taxa",
        amount_min_cents: 45_000,
        amount_max_cents: 45_000,
      },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload.created).toBe(false);
    expect(payload.updated).toBe(true);
    const bill = source.bills.get("energia");
    expect(bill?.description).toBe("Energia elétrica + taxa");
    expect(bill?.amountMinCents).toBe(45_000);
    expect(bill?.paidTransactionId).toBe("00000000-0000-4000-8000-000000000099");
  });

  it("rejects incoherent ranges: max < min and exact with min != max", async () => {
    const source = makeMemorySource();
    const { get } = makeTools(source);

    const inverted = await get("upsert_bill").handler(
      {
        idempotency_key: "test-key-up-3",
        id: "x1",
        ...baseArgs,
        amount_min_cents: 50_000,
        amount_max_cents: 40_000,
        precision: "range",
      },
      WRITE_CONTEXT,
    );
    expect(inverted.isError).toBe(true);
    expect(textOf(inverted)).toContain("amount_max_cents");

    const badExact = await get("upsert_bill").handler(
      {
        idempotency_key: "test-key-up-4",
        id: "x2",
        ...baseArgs,
        amount_min_cents: 10_000,
        amount_max_cents: 20_000,
        precision: "exact",
      },
      WRITE_CONTEXT,
    );
    expect(badExact.isError).toBe(true);
    expect(textOf(badExact)).toContain("exact");
    expect(source.bills.size).toBe(0);
  });

  it("dry_run returns the preview and persists nothing", async () => {
    const source = makeMemorySource();
    const { store, get } = makeTools(source);
    const result = await get("upsert_bill").handler(
      { idempotency_key: "test-key-up-dry", dry_run: true, id: "energia", ...baseArgs },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    expect(payloadOf(result).dryRun).toBe(true);
    expect(source.bills.size).toBe(0);
    expect(store.rows()).toHaveLength(0);
  });
});

// --------------------------------------------------------------- mark_bill_paid

describe("mark_bill_paid", () => {
  it("creates exactly ONE out transaction, links the bill and marks it pago", async () => {
    const source = makeMemorySource({ bills: [openBill()] });
    const { get } = makeTools(source);
    const result = await get("mark_bill_paid").handler(
      { idempotency_key: "test-key-pay-1", bill_id: "energia", paid_on: "2026-12-06" },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload.status).toBe("pago");
    const tx = payload.transaction as Record<string, unknown>;
    expect(tx.direction).toBe("out");
    expect(tx.amountCents).toBe(40_000);
    expect(tx.accountId).toBe(CAIXA_ID);
    expect(tx.externalHash).toBe("bill:energia:2026-12");

    expect(source.transactions).toHaveLength(1);
    expect(source.bills.get("energia")?.status).toBe("pago");
    expect(source.bills.get("energia")?.paidTransactionId).toBe(tx.id);
  });

  it("second call with another key is refused (already paid) and never duplicates", async () => {
    const source = makeMemorySource({ bills: [openBill()] });
    const { get } = makeTools(source);
    const args = { bill_id: "energia", paid_on: "2026-12-06" };
    const first = await get("mark_bill_paid").handler(
      { idempotency_key: "test-key-pay-1", ...args },
      WRITE_CONTEXT,
    );
    expect(first.isError).toBeUndefined();

    const second = await get("mark_bill_paid").handler(
      { idempotency_key: "test-key-pay-2", ...args },
      WRITE_CONTEXT,
    );
    expect(second.isError).toBe(true);
    expect(textOf(second)).toContain("já foi paga");
    expect(source.transactions).toHaveLength(1);
  });

  it("same idempotency_key retry replays the stored result (still 1 transaction)", async () => {
    const source = makeMemorySource({ bills: [openBill()] });
    const { store, get } = makeTools(source);
    const args = {
      idempotency_key: "test-key-pay-same",
      bill_id: "energia",
      paid_on: "2026-12-06",
    };
    const first = await get("mark_bill_paid").handler(args, WRITE_CONTEXT);
    const second = await get("mark_bill_paid").handler(args, WRITE_CONTEXT);
    expect(second).toEqual(first);
    expect(source.transactions).toHaveLength(1);
    expect(store.rows()).toHaveLength(1);
  });

  it("range/estimate bills require amount_cents and use the informed value", async () => {
    const source = makeMemorySource({
      bills: [
        openBill({
          id: "energia",
          precision: "range",
          amountMinCents: 40_000,
          amountMaxCents: 60_000,
        }),
      ],
    });
    const { get } = makeTools(source);
    const missing = await get("mark_bill_paid").handler(
      { idempotency_key: "test-key-pay-r1", bill_id: "energia", paid_on: "2026-12-06" },
      WRITE_CONTEXT,
    );
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("valor");
    expect(source.transactions).toHaveLength(0);

    const ok = await get("mark_bill_paid").handler(
      {
        idempotency_key: "test-key-pay-r2",
        bill_id: "energia",
        paid_on: "2026-12-06",
        amount_cents: 51_234,
      },
      WRITE_CONTEXT,
    );
    expect(ok.isError).toBeUndefined();
    expect((payloadOf(ok).transaction as Record<string, unknown>).amountCents).toBe(
      51_234,
    );
  });

  it("receber bills create an in transaction with status recebido (external_hash by due_on)", async () => {
    const source = makeMemorySource({
      bills: [
        openBill({
          id: "salario-31",
          kind: "receber",
          description: "Salário líquido",
          amountMinCents: 242_293,
          amountMaxCents: 242_293,
          dueOn: "2026-12-31",
        }),
      ],
    });
    const { get } = makeTools(source);
    const result = await get("mark_bill_paid").handler(
      {
        idempotency_key: "test-key-pay-rec",
        bill_id: "salario-31",
        paid_on: "2026-12-31",
        account_id: C6_ID,
        category_id: CATEGORY_ID,
      },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload.status).toBe("recebido");
    const tx = payload.transaction as Record<string, unknown>;
    expect(tx.direction).toBe("in");
    expect(tx.externalHash).toBe("bill:salario-31:2026-12");
    expect(tx.accountId).toBe(C6_ID);
    expect(tx.categoryId).toBe(CATEGORY_ID);
    expect(source.bills.get("salario-31")?.status).toBe("recebido");
  });

  it("monthly recurrence creates the next open occurrence (deterministic id, due +1 month)", async () => {
    const source = makeMemorySource({
      bills: [
        openBill({
          id: "aluguel-2026-12",
          description: "Aluguel",
          recurrence: "monthly",
          dueOn: "2026-12-05",
        }),
      ],
    });
    const { get } = makeTools(source);
    const result = await get("mark_bill_paid").handler(
      {
        idempotency_key: "test-key-pay-rec-1",
        bill_id: "aluguel-2026-12",
        paid_on: "2026-12-05",
      },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    const next = payload.nextBill as Record<string, unknown>;
    expect(next.id).toBe("aluguel-2027-01");
    expect(next.dueOn).toBe("2027-01-05");
    expect(next.status).toBe("aberto");
    expect(next.paidTransactionId).toBeNull();
    expect(source.bills.get("aluguel-2027-01")?.status).toBe("aberto");
    expect(source.bills.get("aluguel-2026-12")?.status).toBe("pago");
  });

  it("dry_run previews the payment and persists nothing", async () => {
    const source = makeMemorySource({ bills: [openBill()] });
    const { store, get } = makeTools(source);
    const result = await get("mark_bill_paid").handler(
      {
        idempotency_key: "test-key-pay-dry",
        dry_run: true,
        bill_id: "energia",
        paid_on: "2026-12-06",
      },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    expect(payloadOf(result).dryRun).toBe(true);
    expect(source.transactions).toHaveLength(0);
    expect(source.bills.get("energia")?.status).toBe("aberto");
    expect(store.rows()).toHaveLength(0);
  });

  it("rejects an unknown bill", async () => {
    const source = makeMemorySource();
    const { get } = makeTools(source);
    const result = await get("mark_bill_paid").handler(
      { idempotency_key: "test-key-pay-x", bill_id: "nao-existe", paid_on: "2026-12-06" },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("não encontrada");
  });
});

// ----------------------------------------------------------------- link_refund

function realizedOf(
  transactions: readonly WriteTransaction[],
  from = "2026-12-01",
  to = "2026-12-31",
) {
  return computeRealized({
    from,
    to,
    transactions: transactions.map((row) => ({
      id: row.id,
      occurredOn: row.occurredOn,
      direction: row.direction,
      amountCents: row.amountCents,
      isRefund: row.isRefund,
      refundOfId: row.refundOfId,
      transferId: row.transferId,
    })),
  });
}

describe("link_refund", () => {
  it("pairs a full refund, sets refund_of_id and annuls the purchase in realized", async () => {
    const source = makeMemorySource({
      transactions: [
        ledgerRow({ id: PURCHASE_ID, direction: "out", amountCents: 10_000 }),
        ledgerRow({
          id: REFUND_ID,
          direction: "in",
          amountCents: 10_000,
          isRefund: true,
          occurredOn: "2026-12-12",
          description: "Estorno Mercado",
        }),
      ],
    });
    const before = realizedOf(source.transactions);
    expect(before.entriesCents).toBe(0);
    expect(before.exitsCents).toBe(10_000);
    expect(before.refunds.pendingCount).toBe(1);

    const { get } = makeTools(source);
    const result = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-1",
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload.kind).toBe("full");
    expect(payload.alreadyLinked).toBe(false);
    expect(payload.refundCents).toBe(10_000);
    expect(payload.purchaseCents).toBe(10_000);
    expect(source.transactions.find((row) => row.id === REFUND_ID)?.refundOfId).toBe(
      PURCHASE_ID,
    );

    const after = realizedOf(source.transactions);
    expect(after.entriesCents).toBe(0);
    expect(after.exitsCents).toBe(0);
    expect(after.consideredCount).toBe(0);
    expect(after.annulledPurchaseIds).toEqual([PURCHASE_ID]);
    expect(after.refunds.pairedCount).toBe(1);
    expect(after.refunds.pairedCents).toBe(10_000);
    expect(after.refunds.pendingCount).toBe(0);
  });

  it("partial refund nets the purchase exit in realized", async () => {
    const source = makeMemorySource({
      transactions: [
        ledgerRow({ id: PURCHASE_ID, direction: "out", amountCents: 10_000 }),
        ledgerRow({
          id: REFUND_ID,
          direction: "in",
          amountCents: 3_000,
          isRefund: true,
          occurredOn: "2026-12-12",
        }),
      ],
    });
    const { get } = makeTools(source);
    const result = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-2",
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    expect(payloadOf(result).kind).toBe("partial");

    const realized = realizedOf(source.transactions);
    expect(realized.entriesCents).toBe(0);
    expect(realized.exitsCents).toBe(7_000);
    expect(realized.consideredCount).toBe(1);
    expect(realized.partialRefundPurchaseIds).toEqual([PURCHASE_ID]);
  });

  it("rejects a refund that is not an is_refund entry and a refund larger than the purchase", async () => {
    const source = makeMemorySource({
      transactions: [
        ledgerRow({ id: PURCHASE_ID, direction: "out", amountCents: 5_000 }),
        ledgerRow({ id: OTHER_PURCHASE_ID, direction: "out", amountCents: 20_000 }),
        ledgerRow({
          id: REFUND_ID,
          direction: "in",
          amountCents: 10_000,
          isRefund: true,
          occurredOn: "2026-12-12",
        }),
        ledgerRow({
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccc04",
          direction: "in",
          amountCents: 1_000,
          isRefund: false,
          description: "Salário",
        }),
      ],
    });
    const { get } = makeTools(source);

    const notRefund = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-3",
        refund_id: "cccccccc-cccc-4ccc-8ccc-cccccccccc04",
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(notRefund.isError).toBe(true);
    expect(textOf(notRefund)).toContain("não é um estorno");

    const tooBig = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-4",
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(tooBig.isError).toBe(true);
    expect(textOf(tooBig)).toContain("maior que a compra");

    const notPurchase = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-5",
        refund_id: REFUND_ID,
        purchase_id: "cccccccc-cccc-4ccc-8ccc-cccccccccc04",
      },
      WRITE_CONTEXT,
    );
    expect(notPurchase.isError).toBe(true);
    expect(textOf(notPurchase)).toContain("não é uma compra");

    expect(
      source.transactions.find((row) => row.id === REFUND_ID)?.refundOfId,
    ).toBeNull();
  });

  it("refuses a refund already paired with another purchase and detects cycles", async () => {
    const source = makeMemorySource({
      transactions: [
        ledgerRow({ id: PURCHASE_ID, direction: "out", amountCents: 10_000 }),
        ledgerRow({ id: OTHER_PURCHASE_ID, direction: "out", amountCents: 10_000 }),
        ledgerRow({
          id: REFUND_ID,
          direction: "in",
          amountCents: 10_000,
          isRefund: true,
          occurredOn: "2026-12-12",
          refundOfId: OTHER_PURCHASE_ID,
        }),
      ],
    });
    const { get } = makeTools(source);
    const alreadyPaired = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-6",
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(alreadyPaired.isError).toBe(true);
    expect(textOf(alreadyPaired)).toContain("já pareado");

    // Cycle: purchase already points to this refund.
    const cyclic = makeMemorySource({
      transactions: [
        ledgerRow({
          id: PURCHASE_ID,
          direction: "out",
          amountCents: 10_000,
          refundOfId: REFUND_ID,
        }),
        ledgerRow({
          id: REFUND_ID,
          direction: "in",
          amountCents: 10_000,
          isRefund: true,
          occurredOn: "2026-12-12",
        }),
      ],
    });
    const cyclicTools = makeTools(cyclic);
    const cycle = await cyclicTools.get("link_refund").handler(
      {
        idempotency_key: "test-key-link-7",
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(cycle.isError).toBe(true);
    expect(textOf(cycle)).toContain("ciclo");
  });

  it("re-linking the same pair is idempotent and dry_run persists nothing", async () => {
    const source = makeMemorySource({
      transactions: [
        ledgerRow({ id: PURCHASE_ID, direction: "out", amountCents: 10_000 }),
        ledgerRow({
          id: REFUND_ID,
          direction: "in",
          amountCents: 10_000,
          isRefund: true,
          occurredOn: "2026-12-12",
        }),
      ],
    });
    const { store, get } = makeTools(source);

    const dry = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-dry",
        dry_run: true,
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(dry.isError).toBeUndefined();
    expect(payloadOf(dry).dryRun).toBe(true);
    expect(
      source.transactions.find((row) => row.id === REFUND_ID)?.refundOfId,
    ).toBeNull();
    expect(store.rows()).toHaveLength(0);

    const first = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-8",
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(first.isError).toBeUndefined();
    const again = await get("link_refund").handler(
      {
        idempotency_key: "test-key-link-9",
        refund_id: REFUND_ID,
        purchase_id: PURCHASE_ID,
      },
      WRITE_CONTEXT,
    );
    expect(again.isError).toBeUndefined();
    expect(payloadOf(again).alreadyLinked).toBe(true);
    expect(source.transactions.includes(source.transactions[1] as WriteTransaction)).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------- registration

describe("registry — write tools TASK-4.3", () => {
  it("registers upsert_bill, mark_bill_paid and link_refund under the write scope", () => {
    clearToolRegistry();
    registerBuiltinTools();
    const names = registeredToolNames();
    for (const name of ["upsert_bill", "mark_bill_paid", "link_refund"]) {
      expect(names).toContain(name);
    }
    const writeNames = listToolsForScope("write").map((tool) => tool.name);
    for (const name of ["upsert_bill", "mark_bill_paid", "link_refund"]) {
      expect(writeNames).toContain(name);
    }
    const readNames = listToolsForScope("read").map((tool) => tool.name);
    for (const name of ["upsert_bill", "mark_bill_paid", "link_refund"]) {
      expect(readNames).not.toContain(name);
    }
    clearToolRegistry();
  });
});
