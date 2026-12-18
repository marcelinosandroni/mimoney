import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BalanceAccount } from "@/lib/domain/balance";
import { createMemoryIdempotencyStore } from "@/lib/mcp/idempotency";
import {
  clearToolRegistry,
  findTool,
  listToolsForScope,
  registeredToolNames,
  registerTool,
  type ToolContext,
} from "@/lib/mcp/registry";
import { buildReadTools, type ReadSource } from "@/lib/mcp/tools/read";
import {
  buildWriteTransactionTools,
  type NewTransactionValues,
  type StoredTransaction,
  type TransactionUpdatePatch,
  type TransactionWriteSource,
} from "@/lib/mcp/tools/write-transactions";

/**
 * TASK-4.2 — MCP transaction write tools (`create`/`update`/`delete`).
 *
 * Runs the real tools + real `lib/domain` over an in-memory ledger:
 *   - create changes `get_balance`; update fixes the amount; delete reverts
 *   - business validation: integer cents > 0, ISO date, existing account,
 *     existing category coherent with direction, refund coherence
 *   - same idempotency_key + same payload does not duplicate; same key with a
 *     different payload -> 409; dry_run persists nothing
 *   - delete refuses bills.paid_transaction_id / refund dependents and removes
 *     the whole transfer pair for a transfer leg
 *   - every call (ok or error) writes one audit row through the dispatcher
 */

const OWNER = "33333333-3333-3333-3333-333333333331";
const TOKEN = "44444444-4444-4444-4444-444444444444";
const WRITE_CONTEXT: ToolContext = {
  tokenId: TOKEN,
  ownerId: OWNER,
  scope: "write",
  tokenName: "dev-test",
};
const READ_CONTEXT: ToolContext = {
  tokenId: TOKEN,
  ownerId: OWNER,
  scope: "read",
};

// -------------------------------------------------------------------- ledger

interface LedgerAccount extends BalanceAccount {
  id: string;
  name: string;
}

class MemoryLedger implements TransactionWriteSource {
  accounts: LedgerAccount[] = [
    {
      id: "caixa",
      name: "Caixa",
      kind: "cash",
      usable: true,
      outside_balance: false,
      opening_cents: 100_000,
    },
    {
      id: "c6",
      name: "C6",
      kind: "bank",
      usable: true,
      outside_balance: false,
      opening_cents: 0,
    },
  ];

  categories: { id: string; name: string; direction: "in" | "out" }[] = [
    { id: "comida", name: "comida", direction: "out" },
    { id: "transporte", name: "transporte", direction: "out" },
    { id: "estorno", name: "estorno", direction: "in" },
    { id: "salario", name: "salario", direction: "in" },
  ];

  rows: StoredTransaction[] = [];
  billPayments = new Map<string, string[]>();
  transferHeaders = new Set<string>();
  private seq = 0;

  async findAccount(_ownerId: string, accountId: string) {
    const account = this.accounts.find((candidate) => candidate.id === accountId);
    return account ? { id: account.id } : null;
  }

  async findCategory(_ownerId: string, categoryId: string) {
    const category = this.categories.find((candidate) => candidate.id === categoryId);
    return category ? { id: category.id, direction: category.direction } : null;
  }

  async getTransaction(_ownerId: string, id: string) {
    const row = this.rows.find((candidate) => candidate.id === id);
    return row ? { ...row } : null;
  }

  async hasBillPaymentReference(_ownerId: string, transactionId: string) {
    return (this.billPayments.get(transactionId) ?? []).length > 0;
  }

  async hasRefundDependents(_ownerId: string, transactionId: string) {
    return this.rows.some((row) => row.refundOfId === transactionId);
  }

  async insertTransaction(_ownerId: string, values: NewTransactionValues) {
    if (values.externalHash) {
      const dup = this.rows.some((row) => row.externalHash === values.externalHash);
      if (dup) {
        throw new Error(
          "create_transaction: já existe um lançamento com esses dados (external_hash duplicado).",
        );
      }
    }
    this.seq += 1;
    const row: StoredTransaction = {
      id: `tx-${this.seq}`,
      occurredOn: values.occurredOn,
      accountId: values.accountId,
      categoryId: values.categoryId,
      direction: values.direction,
      amountCents: values.amountCents,
      description: values.description,
      detail: values.detail,
      source: values.source,
      externalHash: values.externalHash,
      isRefund: values.isRefund,
      refundOfId: values.refundOfId,
      transferId: null,
    };
    this.rows.push(row);
    return { ...row };
  }

  async updateTransaction(_ownerId: string, id: string, patch: TransactionUpdatePatch) {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index < 0) return null;
    const current = this.rows[index] as StoredTransaction;
    const next: StoredTransaction = {
      ...current,
      ...(patch.occurredOn !== undefined ? { occurredOn: patch.occurredOn } : {}),
      ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
      ...(patch.direction !== undefined ? { direction: patch.direction } : {}),
      ...(patch.amountCents !== undefined ? { amountCents: patch.amountCents } : {}),
      ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.detail !== undefined ? { detail: patch.detail } : {}),
      ...(patch.isRefund !== undefined ? { isRefund: patch.isRefund } : {}),
      ...(patch.refundOfId !== undefined ? { refundOfId: patch.refundOfId } : {}),
    };
    this.rows[index] = next;
    return { ...next };
  }

  async deleteTransaction(_ownerId: string, id: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.id !== id);
    return this.rows.length < before;
  }

  async deleteTransfer(_ownerId: string, transferId: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.transferId !== transferId);
    const removedLegs = this.rows.length < before;
    const hadHeader = this.transferHeaders.delete(transferId);
    return removedLegs || hadHeader;
  }

  /** Adds a paired transfer directly (as `create_transfer` would). */
  seedTransfer(id: string, amountCents: number, occurredOn = "2026-12-16"): void {
    this.transferHeaders.add(id);
    this.rows.push(
      {
        id: `${id}-out`,
        occurredOn,
        accountId: "caixa",
        categoryId: null,
        direction: "out",
        amountCents,
        description: "Transfer: internal",
        detail: null,
        source: "system",
        externalHash: null,
        isRefund: false,
        refundOfId: null,
        transferId: id,
      },
      {
        id: `${id}-in`,
        occurredOn,
        accountId: "c6",
        categoryId: null,
        direction: "in",
        amountCents,
        description: "Transfer: internal",
        detail: null,
        source: "system",
        externalHash: null,
        isRefund: false,
        refundOfId: null,
        transferId: id,
      },
    );
  }
}

function readSourceOf(ledger: MemoryLedger): ReadSource {
  return {
    accounts: async () => ledger.accounts,
    transactions: async () =>
      ledger.rows.map((row) => ({
        id: row.id,
        occurredOn: row.occurredOn,
        accountId: row.accountId,
        accountName:
          ledger.accounts.find((account) => account.id === row.accountId)?.name ??
          row.accountId,
        direction: row.direction,
        amountCents: row.amountCents,
        categoryId: row.categoryId,
        categoryName:
          ledger.categories.find((category) => category.id === row.categoryId)?.name ??
          null,
        description: row.description,
        detail: row.detail,
        isRefund: row.isRefund,
        refundOfId: row.refundOfId,
        transferId: row.transferId,
        source: row.source,
      })),
    bills: async () => [],
    salary: async () => null,
  };
}

// ------------------------------------------------------------------- helpers

function textOf(result: CallToolResult): string {
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  return result.structuredContent as Record<string, unknown>;
}

function transactionOf(result: CallToolResult): Record<string, unknown> {
  return payloadOf(result).transaction as Record<string, unknown>;
}

async function availableCents(
  ledger: MemoryLedger,
  asOf = "2026-12-18",
): Promise<number> {
  const getBalance = buildReadTools(readSourceOf(ledger)).find(
    (tool) => tool.name === "get_balance",
  );
  if (!getBalance) throw new Error("get_balance not built");
  const result = await getBalance.handler({ date: asOf }, READ_CONTEXT);
  expect(result.isError).toBeUndefined();
  return payloadOf(result).availableCents as number;
}

async function call(
  toolName: string,
  input: unknown,
  context: ToolContext = WRITE_CONTEXT,
) {
  const handler = findTool(toolName)?.handler;
  if (!handler) throw new Error(`tool not registered: ${toolName}`);
  return handler(input, context);
}

/** Fresh in-memory ledger + registered tools + idempotency store. */
function setup() {
  clearToolRegistry();
  const ledger = new MemoryLedger();
  const store = createMemoryIdempotencyStore();
  for (const tool of buildWriteTransactionTools(ledger, { store })) {
    registerTool(tool);
  }
  return { ledger, store };
}

const BASE_CREATE = {
  occurred_on: "2026-12-18",
  account_id: "caixa",
  direction: "out",
  amount_cents: 1_500,
  category_id: "comida",
  description: "Almoço",
};

afterEach(() => {
  clearToolRegistry();
});

// -------------------------------------------------------------- registration

describe("registry wiring", () => {
  it("registers create/update/delete_transaction as scope write", async () => {
    clearToolRegistry();
    const { registerBuiltinTools } = await import("@/lib/mcp/tools/register");
    registerBuiltinTools();
    const names = registeredToolNames();
    expect(names).toContain("create_transaction");
    expect(names).toContain("update_transaction");
    expect(names).toContain("delete_transaction");
    expect(names).toContain("get_balance");
    const writeNames = listToolsForScope("write").map((tool) => tool.name);
    expect(writeNames).toContain("create_transaction");
    expect(writeNames).toContain("update_transaction");
    expect(writeNames).toContain("delete_transaction");
    const readNames = listToolsForScope("read").map((tool) => tool.name);
    expect(readNames).not.toContain("create_transaction");
    expect(readNames).not.toContain("update_transaction");
    expect(readNames).not.toContain("delete_transaction");
    const create = findTool("create_transaction");
    expect(create?.inputSchema.required).toEqual(
      expect.arrayContaining([
        "idempotency_key",
        "occurred_on",
        "account_id",
        "direction",
        "amount_cents",
        "description",
      ]),
    );
  });
});

// -------------------------------------------------------------------- create

describe("create_transaction", () => {
  it("creates the row and changes get_balance (out decreases, in increases)", async () => {
    const { ledger } = setup();
    expect(await availableCents(ledger)).toBe(100_000);

    const created = await call("create_transaction", {
      idempotency_key: "idemkey-create-1",
      ...BASE_CREATE,
    });
    expect(created.isError).toBeUndefined();
    const tx = transactionOf(created);
    expect(tx).toMatchObject({
      occurredOn: "2026-12-18",
      accountId: "caixa",
      direction: "out",
      amountCents: 1_500,
      amountBrl: "R$ 15,00",
      categoryId: "comida",
      description: "Almoço",
      source: "manual",
      isRefund: false,
      refundOfId: null,
      transferId: null,
    });
    expect(typeof tx.id).toBe("string");
    expect(ledger.rows).toHaveLength(1);
    expect(await availableCents(ledger)).toBe(98_500);

    const income = await call("create_transaction", {
      idempotency_key: "idemkey-create-2",
      occurred_on: "2026-12-18",
      account_id: "c6",
      direction: "in",
      amount_cents: 2_000,
      category_id: "salario",
      description: "Salário",
    });
    expect(income.isError).toBeUndefined();
    expect(await availableCents(ledger)).toBe(100_500);
  });

  it("accepts is_refund/refund_of_id coherent with the purchase", async () => {
    const { ledger } = setup();
    const purchase = await call("create_transaction", {
      idempotency_key: "idemkey-purchase",
      ...BASE_CREATE,
      amount_cents: 5_000,
    });
    const purchaseId = transactionOf(purchase).id as string;

    const refund = await call("create_transaction", {
      idempotency_key: "idemkey-refund",
      occurred_on: "2026-12-18",
      account_id: "caixa",
      direction: "in",
      amount_cents: 2_000,
      category_id: "estorno",
      description: "Estorno parcial",
      is_refund: true,
      refund_of_id: purchaseId,
    });
    expect(refund.isError).toBeUndefined();
    const refundTx = transactionOf(refund);
    expect(refundTx).toMatchObject({
      direction: "in",
      isRefund: true,
      refundOfId: purchaseId,
      amountCents: 2_000,
    });
    // Money returns to the account: -5000 + 2000.
    expect(await availableCents(ledger)).toBe(97_000);
  });

  it("validates amount, date, account, category and refund coherence", async () => {
    const { ledger } = setup();

    const floatAmount = await call("create_transaction", {
      idempotency_key: "idemkey-f1",
      ...BASE_CREATE,
      amount_cents: 10.5,
    });
    expect(floatAmount.isError).toBe(true);
    expect(textOf(floatAmount)).toContain("amount_cents");

    const zeroAmount = await call("create_transaction", {
      idempotency_key: "idemkey-f2",
      ...BASE_CREATE,
      amount_cents: 0,
    });
    expect(zeroAmount.isError).toBe(true);

    const badDate = await call("create_transaction", {
      idempotency_key: "idemkey-f3",
      ...BASE_CREATE,
      occurred_on: "18/12/2026",
    });
    expect(badDate.isError).toBe(true);
    expect(textOf(badDate)).toContain("occurred_on");

    const unknownAccount = await call("create_transaction", {
      idempotency_key: "idemkey-f4",
      ...BASE_CREATE,
      account_id: "nao-existe",
    });
    expect(unknownAccount.isError).toBe(true);
    expect(textOf(unknownAccount)).toContain("Conta não encontrada");

    const unknownCategory = await call("create_transaction", {
      idempotency_key: "idemkey-f5",
      ...BASE_CREATE,
      category_id: "nao-existe",
    });
    expect(unknownCategory.isError).toBe(true);
    expect(textOf(unknownCategory)).toContain("Categoria não encontrada");

    const wrongCategoryDirection = await call("create_transaction", {
      idempotency_key: "idemkey-f6",
      ...BASE_CREATE,
      category_id: "comida",
      direction: "in",
    });
    expect(wrongCategoryDirection.isError).toBe(true);
    expect(textOf(wrongCategoryDirection)).toContain("incoerente");

    const refundOut = await call("create_transaction", {
      idempotency_key: "idemkey-f7",
      ...BASE_CREATE,
      is_refund: true,
      direction: "out",
      category_id: "transporte",
    });
    expect(refundOut.isError).toBe(true);
    expect(textOf(refundOut)).toContain("Estorno");

    const refundWithoutFlag = await call("create_transaction", {
      idempotency_key: "idemkey-f8",
      ...BASE_CREATE,
      refund_of_id: "tx-inexistente",
    });
    expect(refundWithoutFlag.isError).toBe(true);
    expect(textOf(refundWithoutFlag)).toContain("refund_of_id exige is_refund=true");

    expect(ledger.rows).toHaveLength(0);
    expect(await availableCents(ledger)).toBe(100_000);
  });

  it("rejects refund_of_id pointing to a refund or a transfer leg", async () => {
    const { ledger } = setup();
    const purchase = await call("create_transaction", {
      idempotency_key: "idemkey-p",
      ...BASE_CREATE,
    });
    const purchaseId = transactionOf(purchase).id as string;
    const refund = await call("create_transaction", {
      idempotency_key: "idemkey-r",
      occurred_on: "2026-12-18",
      account_id: "caixa",
      direction: "in",
      amount_cents: 500,
      description: "Estorno",
      is_refund: true,
      refund_of_id: purchaseId,
    });
    const refundId = transactionOf(refund).id as string;

    const refundOfRefund = await call("create_transaction", {
      idempotency_key: "idemkey-r2",
      occurred_on: "2026-12-18",
      account_id: "caixa",
      direction: "in",
      amount_cents: 500,
      description: "Estorno de estorno",
      is_refund: true,
      refund_of_id: refundId,
    });
    expect(refundOfRefund.isError).toBe(true);
    expect(textOf(refundOfRefund)).toContain("deve apontar para uma compra");

    ledger.seedTransfer("tr-x", 1_000);
    const refundOfTransfer = await call("create_transaction", {
      idempotency_key: "idemkey-r3",
      occurred_on: "2026-12-18",
      account_id: "caixa",
      direction: "in",
      amount_cents: 500,
      description: "Estorno de transferência",
      is_refund: true,
      refund_of_id: "tr-x-out",
    });
    expect(refundOfTransfer.isError).toBe(true);
    expect(textOf(refundOfTransfer)).toContain("deve apontar para uma compra");
  });

  it("rejects missing idempotency_key, read tokens (403) and external_hash duplicates", async () => {
    const { ledger, store } = setup();

    const missingKey = await call("create_transaction", BASE_CREATE);
    expect(missingKey.isError).toBe(true);
    expect(textOf(missingKey)).toContain("idempotency_key obrigatório");

    const readToken = await call(
      "create_transaction",
      { idempotency_key: "idemkey-read", ...BASE_CREATE },
      READ_CONTEXT,
    );
    expect(readToken.isError).toBe(true);
    expect(textOf(readToken)).toContain("403 Forbidden");
    expect(store.rows()).toHaveLength(0);

    const first = await call("create_transaction", {
      idempotency_key: "idemkey-hash-1",
      ...BASE_CREATE,
      external_hash: "hash-abc",
    });
    expect(first.isError).toBeUndefined();
    const duplicate = await call("create_transaction", {
      idempotency_key: "idemkey-hash-2",
      ...BASE_CREATE,
      external_hash: "hash-abc",
    });
    expect(duplicate.isError).toBe(true);
    expect(textOf(duplicate)).toContain("external_hash duplicado");
    expect(ledger.rows).toHaveLength(1);
  });

  it("dry_run validates and returns a preview without persisting", async () => {
    const { ledger, store } = setup();
    const preview = await call("create_transaction", {
      idempotency_key: "idemkey-dry",
      dry_run: true,
      ...BASE_CREATE,
    });
    expect(preview.isError).toBeUndefined();
    expect(payloadOf(preview)).toMatchObject({ dryRun: true, action: "create" });
    expect(transactionOf(preview)).toMatchObject({
      id: "(dry-run)",
      amountCents: 1_500,
      description: "Almoço",
    });
    expect(ledger.rows).toHaveLength(0);
    expect(store.rows()).toHaveLength(0);
    expect(await availableCents(ledger)).toBe(100_000);
  });
});

// --------------------------------------------------------------- idempotency

describe("idempotency", () => {
  it("retry with the same key + same payload returns the stored result without duplicating", async () => {
    const { ledger } = setup();
    const args = { idempotency_key: "idemkey-idem", ...BASE_CREATE };

    const first = await call("create_transaction", args);
    const second = await call("create_transaction", { ...args });
    const third = await call("create_transaction", {
      description: BASE_CREATE.description,
      amount_cents: BASE_CREATE.amount_cents,
      category_id: BASE_CREATE.category_id,
      direction: BASE_CREATE.direction,
      account_id: BASE_CREATE.account_id,
      occurred_on: BASE_CREATE.occurred_on,
      idempotency_key: "idemkey-idem",
    });

    expect(second.structuredContent).toEqual(first.structuredContent);
    expect(third.structuredContent).toEqual(first.structuredContent);
    expect(ledger.rows).toHaveLength(1);
    expect(await availableCents(ledger)).toBe(98_500);
  });

  it("same key with a different payload -> 409 conflict and no second write", async () => {
    const { ledger } = setup();
    await call("create_transaction", {
      idempotency_key: "idemkey-conflict",
      ...BASE_CREATE,
    });
    const conflict = await call("create_transaction", {
      idempotency_key: "idemkey-conflict",
      ...BASE_CREATE,
      amount_cents: 9_999,
    });
    expect(conflict.isError).toBe(true);
    expect(textOf(conflict)).toContain("409 Conflict");
    expect(ledger.rows).toHaveLength(1);
  });

  it("a rejected call releases the key so a corrected retry runs", async () => {
    const { ledger } = setup();
    const invalid = await call("create_transaction", {
      idempotency_key: "idemkey-retry",
      ...BASE_CREATE,
      account_id: "nao-existe",
    });
    expect(invalid.isError).toBe(true);
    const retry = await call("create_transaction", {
      idempotency_key: "idemkey-retry",
      ...BASE_CREATE,
      account_id: "caixa",
    });
    expect(retry.isError).toBeUndefined();
    expect(ledger.rows).toHaveLength(1);
  });

  it("dry_run does not consume the key", async () => {
    const { ledger } = setup();
    await call("create_transaction", {
      idempotency_key: "idemkey-dry-real",
      dry_run: true,
      ...BASE_CREATE,
    });
    const real = await call("create_transaction", {
      idempotency_key: "idemkey-dry-real",
      ...BASE_CREATE,
    });
    expect(real.isError).toBeUndefined();
    expect(ledger.rows).toHaveLength(1);
  });
});

// -------------------------------------------------------------------- update

describe("update_transaction", () => {
  it("updates a partial amount, returns the record and corrects get_balance", async () => {
    const { ledger } = setup();
    const created = await call("create_transaction", {
      idempotency_key: "idemkey-u1",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;
    expect(await availableCents(ledger)).toBe(98_500);

    const updated = await call("update_transaction", {
      idempotency_key: "idemkey-u2",
      id,
      amount_cents: 2_000,
    });
    expect(updated.isError).toBeUndefined();
    expect(transactionOf(updated)).toMatchObject({
      id,
      amountCents: 2_000,
      amountBrl: "R$ 20,00",
      description: "Almoço",
      categoryId: "comida",
      occurredOn: "2026-12-18",
      direction: "out",
    });
    expect(await availableCents(ledger)).toBe(98_000);

    const cleared = await call("update_transaction", {
      idempotency_key: "idemkey-u3",
      id,
      category_id: null,
      description: "Almoço atualizado",
      detail: "com nota",
    });
    expect(cleared.isError).toBeUndefined();
    expect(transactionOf(cleared)).toMatchObject({
      categoryId: null,
      description: "Almoço atualizado",
      detail: "com nota",
      amountCents: 2_000,
    });
  });

  it("requires at least one field and an existing id", async () => {
    setup();
    const created = await call("create_transaction", {
      idempotency_key: "idemkey-u4",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;

    const empty = await call("update_transaction", { idempotency_key: "idemkey-u5", id });
    expect(empty.isError).toBe(true);
    expect(textOf(empty)).toContain("ao menos um campo");

    const missing = await call("update_transaction", {
      idempotency_key: "idemkey-u6",
      id: "nao-existe",
      amount_cents: 100,
    });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("não encontrado");
  });

  it("rejects incoherent updates (direction/refund, account, category)", async () => {
    const { ledger } = setup();
    const created = await call("create_transaction", {
      idempotency_key: "idemkey-u7",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;

    const wrongCategory = await call("update_transaction", {
      idempotency_key: "idemkey-u8",
      id,
      category_id: "salario",
    });
    expect(wrongCategory.isError).toBe(true);
    expect(textOf(wrongCategory)).toContain("incoerente");

    const unknownAccount = await call("update_transaction", {
      idempotency_key: "idemkey-u9",
      id,
      account_id: "nao-existe",
    });
    expect(unknownAccount.isError).toBe(true);
    expect(textOf(unknownAccount)).toContain("Conta não encontrada");

    const refund = await call("create_transaction", {
      idempotency_key: "idemkey-u10",
      occurred_on: "2026-12-18",
      account_id: "caixa",
      direction: "in",
      amount_cents: 500,
      description: "Estorno",
      is_refund: true,
      refund_of_id: id,
    });
    const refundId = transactionOf(refund).id as string;
    expect(refund.isError).toBeUndefined();

    const refundToOut = await call("update_transaction", {
      idempotency_key: "idemkey-u11",
      id: refundId,
      direction: "out",
    });
    expect(refundToOut.isError).toBe(true);
    expect(textOf(refundToOut)).toContain("Estorno");

    // The purchase now has a refund leg and cannot flip to an entry.
    const purchaseToIn = await call("update_transaction", {
      idempotency_key: "idemkey-u12",
      id,
      direction: "in",
      category_id: "salario",
    });
    expect(purchaseToIn.isError).toBe(true);
    expect(textOf(purchaseToIn)).toContain("estornos vinculados");

    // Nothing changed in the ledger.
    expect(ledger.rows.find((row) => row.id === id)?.amountCents).toBe(1_500);
    expect(ledger.rows.find((row) => row.id === id)?.direction).toBe("out");
    expect(ledger.rows.find((row) => row.id === refundId)?.direction).toBe("in");
  });

  it("refuses to edit a transfer leg individually", async () => {
    const { ledger } = setup();
    ledger.seedTransfer("tr-edit", 2_000);
    const result = await call("update_transaction", {
      idempotency_key: "idemkey-u13",
      id: "tr-edit-out",
      amount_cents: 500,
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("perna de transferência");
    expect(ledger.rows.find((row) => row.id === "tr-edit-out")?.amountCents).toBe(2_000);
  });

  it("dry_run previews the updated record without persisting", async () => {
    const { ledger } = setup();
    const created = await call("create_transaction", {
      idempotency_key: "idemkey-u14",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;

    const preview = await call("update_transaction", {
      idempotency_key: "idemkey-u15",
      id,
      amount_cents: 4_000,
      dry_run: true,
    });
    expect(preview.isError).toBeUndefined();
    expect(payloadOf(preview)).toMatchObject({ dryRun: true, action: "update" });
    expect(transactionOf(preview)).toMatchObject({ id, amountCents: 4_000 });
    expect(ledger.rows.find((row) => row.id === id)?.amountCents).toBe(1_500);
    expect(await availableCents(ledger)).toBe(98_500);
  });
});

// -------------------------------------------------------------------- delete

describe("delete_transaction", () => {
  it("deletes the row and reverts get_balance", async () => {
    const { ledger } = setup();
    const created = await call("create_transaction", {
      idempotency_key: "idemkey-d1",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;
    expect(await availableCents(ledger)).toBe(98_500);

    const deleted = await call("delete_transaction", {
      idempotency_key: "idemkey-d2",
      id,
    });
    expect(deleted.isError).toBeUndefined();
    expect(payloadOf(deleted)).toEqual({ deleted: true, id });
    expect(ledger.rows).toHaveLength(0);
    expect(await availableCents(ledger)).toBe(100_000);

    const again = await call("delete_transaction", { idempotency_key: "idemkey-d3", id });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("não encontrado");
  });

  it("refuses to delete a bill-paid transaction (paid_transaction_id)", async () => {
    const { ledger } = setup();
    const created = await call("create_transaction", {
      idempotency_key: "idemkey-d4",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;
    ledger.billPayments.set(id, ["bill-1"]);

    const blocked = await call("delete_transaction", {
      idempotency_key: "idemkey-d5",
      id,
    });
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain("paid_transaction_id");
    expect(ledger.rows).toHaveLength(1);
  });

  it("refuses to delete a purchase that still has refunds linked", async () => {
    const { ledger } = setup();
    const purchase = await call("create_transaction", {
      idempotency_key: "idemkey-d6",
      ...BASE_CREATE,
    });
    const purchaseId = transactionOf(purchase).id as string;
    await call("create_transaction", {
      idempotency_key: "idemkey-d7",
      occurred_on: "2026-12-18",
      account_id: "caixa",
      direction: "in",
      amount_cents: 500,
      description: "Estorno",
      is_refund: true,
      refund_of_id: purchaseId,
    });

    const blocked = await call("delete_transaction", {
      idempotency_key: "idemkey-d8",
      id: purchaseId,
    });
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain("estornos vinculados");
    expect(ledger.rows).toHaveLength(2);
  });

  it("deletes the whole transfer pair when the id is a transfer leg", async () => {
    const { ledger } = setup();
    ledger.seedTransfer("tr-del", 2_000);
    // caixa -2000, c6 +2000: available unchanged (cash + bank).
    expect(await availableCents(ledger)).toBe(100_000);

    const deleted = await call("delete_transaction", {
      idempotency_key: "idemkey-d9",
      id: "tr-del-out",
    });
    expect(deleted.isError).toBeUndefined();
    expect(payloadOf(deleted)).toEqual({
      deleted: true,
      id: "tr-del-out",
      transferId: "tr-del",
      legsDeleted: 2,
      transferDeleted: true,
    });
    expect(ledger.rows).toHaveLength(0);
    expect(ledger.transferHeaders.size).toBe(0);
    expect(await availableCents(ledger)).toBe(100_000);
  });

  it("dry_run previews the delete without removing anything", async () => {
    const { ledger } = setup();
    const created = await call("create_transaction", {
      idempotency_key: "idemkey-d10",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;
    const preview = await call("delete_transaction", {
      idempotency_key: "idemkey-d11",
      id,
      dry_run: true,
    });
    expect(preview.isError).toBeUndefined();
    expect(payloadOf(preview)).toEqual({ dryRun: true, action: "delete", id });
    expect(ledger.rows).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------- audit

const recordToolCall = vi.hoisted(() => vi.fn(async (_entry: unknown) => {}));
vi.mock("@/lib/mcp/audit-sink", () => ({ recordToolCall }));

describe("audit_log via dispatcher", () => {
  const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      process.env[key] =
        key === "NEXT_PUBLIC_SUPABASE_URL" ? "https://x.supabase.co" : "test-key";
    }
    recordToolCall.mockClear();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("writes one audit row per call (success and error) with tool name and outcome", async () => {
    const { ledger } = setup();

    const created = await call("create_transaction", {
      idempotency_key: "idemkey-audit-1",
      ...BASE_CREATE,
    });
    const id = transactionOf(created).id as string;

    await call("update_transaction", {
      idempotency_key: "idemkey-audit-2",
      id,
      amount_cents: 2_000,
    });

    await call("delete_transaction", { idempotency_key: "idemkey-audit-3", id });

    const failed = await call("create_transaction", {
      idempotency_key: "idemkey-audit-4",
      ...BASE_CREATE,
      amount_cents: 0,
    });
    expect(failed.isError).toBe(true);

    expect(recordToolCall).toHaveBeenCalledTimes(4);
    const entries = recordToolCall.mock.calls.map(
      (callArgs) =>
        callArgs[0] as {
          tool: string;
          ok: boolean;
          error: string | null;
          result: unknown;
          idempotencyKey?: string | null;
        },
    );
    expect(entries.map((entry) => entry.tool)).toEqual([
      "create_transaction",
      "update_transaction",
      "delete_transaction",
      "create_transaction",
    ]);
    expect(entries.map((entry) => entry.ok)).toEqual([true, true, true, false]);
    expect(entries[3]?.error).toContain("amount_cents");
    expect(entries[3]?.result).toBeNull();
    expect(entries[0]?.result).toMatchObject({
      transaction: { amountCents: 1_500, description: "Almoço" },
    });
    expect(entries[0]?.idempotencyKey).toBe("idemkey-audit-1");
    expect(ledger.rows).toHaveLength(0);
  });
});
