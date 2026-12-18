import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  isValidTransferPair,
  type TransferAccount,
  type TransferLeg,
  type TransferPair,
} from "@/lib/domain/transfers";
import { createMemoryIdempotencyStore } from "@/lib/mcp/idempotency";
import {
  clearToolRegistry,
  findTool,
  listToolsForScope,
  registeredToolNames,
  registerTool,
  type ToolContext,
} from "@/lib/mcp/registry";
import {
  buildReadTools,
  type ReadSource,
  type SourceTransaction,
} from "@/lib/mcp/tools/read";
import {
  buildWriteTransferTools,
  type StoredTransfer,
  type StoredTransferLeg,
  type StoredTransferPair,
  type TransferWriteSource,
} from "@/lib/mcp/tools/write-transfers";

/**
 * TASK-4.4 — MCP write tool `create_transfer` (atomic pair, neutral realized).
 *
 * Runs the real tool + real `lib/domain/transfers.ts` over an in-memory ledger:
 *   - returns the pair (header + `[out, in]` legs) with shared transferId
 *   - `get_realized` is unchanged (legs are excluded) while `get_balance`
 *     redistributes between accounts with the same available total
 *   - same idempotency_key + same payload replays without duplicating; a
 *     different payload is a 409 conflict; dry_run persists nothing
 *   - invalid legs (same account, unknown/inactive account, amount <= 0 or
 *     non-integer, bad date, bad kind) are rejected with zero rows persisted
 *   - a failure during the write leaves no header nor leg (atomic pair) and
 *     a broken persistence returning a single leg never yields success
 */

const OWNER = "33333333-3333-3333-3333-333333333331";
const OTHER_OWNER = "55555555-5555-5555-5555-555555555555";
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

interface LedgerAccount extends TransferAccount {
  ownerId: string;
  name: string;
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number;
}

interface LedgerRow {
  id: string;
  occurredOn: string;
  accountId: string;
  direction: "in" | "out";
  amountCents: number;
  categoryId: string | null;
  description: string;
  detail: string | null;
  isRefund: boolean;
  refundOfId: string | null;
  transferId: string | null;
  source: string;
}

class MemoryTransferLedger implements TransferWriteSource {
  accounts: LedgerAccount[] = [
    {
      id: "caixa",
      ownerId: OWNER,
      name: "Caixa",
      kind: "cash",
      isActive: true,
      usable: true,
      outside_balance: false,
      opening_cents: 100_000,
    },
    {
      id: "c6",
      ownerId: OWNER,
      name: "C6",
      kind: "bank",
      isActive: true,
      usable: true,
      outside_balance: false,
      opening_cents: 0,
    },
    {
      id: "cdb",
      ownerId: OWNER,
      name: "CDB",
      kind: "liquidity",
      isActive: true,
      usable: true,
      outside_balance: false,
      opening_cents: 0,
    },
    {
      id: "cartao",
      ownerId: OWNER,
      name: "Cartão",
      kind: "card",
      isActive: true,
      usable: true,
      outside_balance: false,
      opening_cents: 0,
    },
    {
      id: "velha",
      ownerId: OWNER,
      name: "Conta velha",
      kind: "bank",
      isActive: false,
      usable: true,
      outside_balance: false,
      opening_cents: 0,
    },
    {
      id: "alheia",
      ownerId: OTHER_OWNER,
      name: "Conta de outro dono",
      kind: "bank",
      isActive: true,
      usable: true,
      outside_balance: false,
      opening_cents: 0,
    },
  ];

  categories = [
    { id: "salario", name: "salario" },
    { id: "comida", name: "comida" },
  ];

  rows: LedgerRow[] = [
    {
      id: "seed-in",
      occurredOn: "2026-12-05",
      accountId: "caixa",
      direction: "in",
      amountCents: 5_000,
      categoryId: "salario",
      description: "Salário",
      detail: null,
      isRefund: false,
      refundOfId: null,
      transferId: null,
      source: "manual",
    },
    {
      id: "seed-out",
      occurredOn: "2026-12-06",
      accountId: "caixa",
      direction: "out",
      amountCents: 1_500,
      categoryId: "comida",
      description: "Almoço",
      detail: null,
      isRefund: false,
      refundOfId: null,
      transferId: null,
      source: "manual",
    },
  ];

  transfers: StoredTransfer[] = [];
  failNext = false;
  returnSingleLeg = false;
  private seq = 0;

  async findAccount(ownerId: string, accountId: string) {
    const account = this.accounts.find(
      (candidate) => candidate.id === accountId && candidate.ownerId === ownerId,
    );
    return account
      ? { id: account.id, kind: account.kind, isActive: account.isActive }
      : null;
  }

  async createTransfer(
    _ownerId: string,
    pair: TransferPair,
  ): Promise<StoredTransferPair> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("create_transfer: falha simulada no meio do par");
    }
    this.seq += 1;
    const transferId = `tr-${this.seq}`;
    const transfer: StoredTransfer = {
      id: transferId,
      fromAccountId: pair.transfer.fromAccountId,
      toAccountId: pair.transfer.toAccountId,
      amountCents: pair.transfer.amountCents,
      occurredOn: pair.transfer.occurredOn,
      kind: pair.transfer.kind,
      note: pair.transfer.note,
    };

    const legs: [StoredTransferLeg, StoredTransferLeg] = [
      {
        ...pair.legs[0],
        // Mirrors the RPC: description is always "Transfer: <kind>", note goes to detail.
        description: `Transfer: ${pair.transfer.kind}`,
        detail: pair.transfer.note,
        id: `${transferId}-out`,
        transferId,
      },
      {
        ...pair.legs[1],
        description: `Transfer: ${pair.transfer.kind}`,
        detail: pair.transfer.note,
        id: `${transferId}-in`,
        transferId,
      },
    ];

    // Commit header + both legs together (simulates the RPC transaction).
    this.transfers.push(transfer);
    this.rows.push(
      ...legs.map((leg) => ({
        id: leg.id,
        occurredOn: leg.occurredOn,
        accountId: leg.accountId,
        direction: leg.direction,
        amountCents: leg.amountCents,
        categoryId: leg.categoryId,
        description: leg.description,
        detail: leg.detail,
        isRefund: leg.isRefund,
        refundOfId: null,
        transferId: leg.transferId,
        source: leg.source,
      })),
    );

    if (this.returnSingleLeg) {
      this.returnSingleLeg = false;
      return {
        transfer,
        legs: [legs[0]] as unknown as [StoredTransferLeg, StoredTransferLeg],
      };
    }
    return { transfer, legs };
  }

  legsOf(transferId: string): StoredTransferLeg[] {
    return this.rows
      .filter((row) => row.transferId === transferId)
      .map((row) => ({
        id: row.id,
        transferId: row.transferId as string,
        accountId: row.accountId,
        direction: row.direction,
        amountCents: row.amountCents,
        occurredOn: row.occurredOn,
        description: row.description,
        detail: row.detail,
        source: row.source,
        isRefund: row.isRefund,
        categoryId: row.categoryId,
      }));
  }
}

function readSourceOf(ledger: MemoryTransferLedger): ReadSource {
  return {
    accounts: async () =>
      ledger.accounts
        .filter((account) => account.ownerId === OWNER)
        .map((account) => ({
          id: account.id,
          name: account.name,
          kind: account.kind,
          usable: account.usable,
          outside_balance: account.outside_balance,
          opening_cents: account.opening_cents,
        })),
    transactions: async () =>
      ledger.rows.map(
        (row): SourceTransaction => ({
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
        }),
      ),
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

function transferOf(result: CallToolResult): Record<string, unknown> {
  return payloadOf(result).transfer as Record<string, unknown>;
}

function legsOf(result: CallToolResult): Record<string, unknown>[] {
  return payloadOf(result).legs as Record<string, unknown>[];
}

async function call(
  toolName: string,
  input: unknown,
  context: ToolContext = WRITE_CONTEXT,
): Promise<CallToolResult> {
  const handler = findTool(toolName)?.handler;
  if (!handler) throw new Error(`tool not registered: ${toolName}`);
  return handler(input, context);
}

/** Fresh in-memory ledger + registered read/write tools + idempotency store. */
function setup() {
  clearToolRegistry();
  const ledger = new MemoryTransferLedger();
  const store = createMemoryIdempotencyStore();
  for (const tool of buildReadTools(readSourceOf(ledger))) {
    registerTool(tool);
  }
  for (const tool of buildWriteTransferTools(ledger, { store })) {
    registerTool(tool);
  }
  return { ledger, store };
}

async function balance(_ledger: MemoryTransferLedger, date = "2026-12-18") {
  const result = await call("get_balance", { date }, READ_CONTEXT);
  expect(result.isError).toBeUndefined();
  return payloadOf(result) as {
    availableCents: number;
    components: { accountId: string; balanceCents: number }[];
  };
}

async function realized(
  _ledger: MemoryTransferLedger,
  from = "2026-12-01",
  to = "2026-12-31",
) {
  const result = await call("get_realized", { from, to }, READ_CONTEXT);
  expect(result.isError).toBeUndefined();
  return payloadOf(result) as {
    entriesCents: number;
    exitsCents: number;
    netCents: number;
    consideredCount: number;
    grossCount: number;
    excluded: { transferLegsCount: number };
  };
}

const BASE_TRANSFER = {
  from_account_id: "caixa",
  to_account_id: "cdb",
  amount_cents: 20_000,
  occurred_on: "2026-12-16",
  kind: "cdb_apply",
  description: "Aplicação CDB",
};

afterEach(() => {
  clearToolRegistry();
});

// -------------------------------------------------------------- registration

describe("registry wiring", () => {
  it("registers create_transfer as scope write with the expected required fields", async () => {
    clearToolRegistry();
    const { registerBuiltinTools } = await import("@/lib/mcp/tools/register");
    registerBuiltinTools();
    const names = registeredToolNames();
    expect(names).toContain("create_transfer");

    const writeNames = listToolsForScope("write").map((tool) => tool.name);
    expect(writeNames).toContain("create_transfer");
    const readNames = listToolsForScope("read").map((tool) => tool.name);
    expect(readNames).not.toContain("create_transfer");

    const tool = findTool("create_transfer");
    expect(tool?.scope).toBe("write");
    expect(tool?.inputSchema.required).toEqual(
      expect.arrayContaining([
        "idempotency_key",
        "from_account_id",
        "to_account_id",
        "amount_cents",
        "occurred_on",
      ]),
    );
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["description", "kind", "dry_run", "idempotency_key"]),
    );
  });
});

// ------------------------------------------------------------------- create

describe("create_transfer", () => {
  it("creates the atomic pair (header + out/in legs) and returns it", async () => {
    const { ledger } = setup();

    const result = await call("create_transfer", {
      idempotency_key: "transfer-idem-1",
      ...BASE_TRANSFER,
    });
    expect(result.isError).toBeUndefined();

    const transfer = transferOf(result);
    expect(transfer).toMatchObject({
      fromAccountId: "caixa",
      toAccountId: "cdb",
      amountCents: 20_000,
      amountBrl: "R$ 200,00",
      occurredOn: "2026-12-16",
      kind: "cdb_apply",
      note: "Aplicação CDB",
    });
    expect(typeof transfer.id).toBe("string");

    const legs = legsOf(result);
    expect(legs).toHaveLength(2);
    expect(legs[0]).toMatchObject({
      transferId: transfer.id,
      accountId: "caixa",
      direction: "out",
      amountCents: 20_000,
      amountBrl: "R$ 200,00",
      occurredOn: "2026-12-16",
      description: "Transfer: cdb_apply",
      detail: "Aplicação CDB",
      source: "system",
      isRefund: false,
      categoryId: null,
    });
    expect(legs[1]).toMatchObject({
      transferId: transfer.id,
      accountId: "cdb",
      direction: "in",
      amountCents: 20_000,
      isRefund: false,
      categoryId: null,
    });

    expect(ledger.transfers).toHaveLength(1);
    const storedLegs = ledger.legsOf(transfer.id as string);
    expect(storedLegs).toHaveLength(2);
    expect(isValidTransferPair(storedLegs as unknown as TransferLeg[])).toBe(true);
  });

  it("leaves get_realized unchanged and only redistributes get_balance", async () => {
    const { ledger } = setup();

    const realizedBefore = await realized(ledger);
    const balanceBefore = await balance(ledger);
    expect(realizedBefore).toMatchObject({
      entriesCents: 5_000,
      exitsCents: 1_500,
      netCents: 3_500,
      consideredCount: 2,
    });
    expect(balanceBefore.availableCents).toBe(103_500);
    const componentBefore = (id: string) =>
      balanceBefore.components.find((line) => line.accountId === id)?.balanceCents;
    expect(componentBefore("caixa")).toBe(103_500);
    expect(componentBefore("cdb")).toBe(0);

    const result = await call("create_transfer", {
      idempotency_key: "transfer-idem-neutral",
      from_account_id: "caixa",
      to_account_id: "cdb",
      amount_cents: 20_000,
      occurred_on: "2026-12-16",
    });
    expect(result.isError).toBeUndefined();
    expect(transferOf(result).kind).toBe("cdb_apply");

    const realizedAfter = await realized(ledger);
    expect(realizedAfter.entriesCents).toBe(realizedBefore.entriesCents);
    expect(realizedAfter.exitsCents).toBe(realizedBefore.exitsCents);
    expect(realizedAfter.netCents).toBe(realizedBefore.netCents);
    expect(realizedAfter.consideredCount).toBe(realizedBefore.consideredCount);
    expect(realizedAfter.excluded.transferLegsCount).toBe(
      realizedBefore.excluded.transferLegsCount + 2,
    );
    expect(realizedAfter.grossCount).toBe(realizedBefore.grossCount + 2);

    const balanceAfter = await balance(ledger);
    expect(balanceAfter.availableCents).toBe(103_500);
    const componentAfter = (id: string) =>
      balanceAfter.components.find((line) => line.accountId === id)?.balanceCents;
    expect(componentAfter("caixa")).toBe(83_500);
    expect(componentAfter("cdb")).toBe(20_000);
    expect(componentAfter("c6")).toBe(0);
  });

  it("infers kind from the accounts when omitted and honors an explicit kind", async () => {
    const { ledger } = setup();

    const apply = await call("create_transfer", {
      idempotency_key: "transfer-kind-1",
      from_account_id: "caixa",
      to_account_id: "cdb",
      amount_cents: 10_000,
      occurred_on: "2026-12-16",
    });
    expect(apply.isError).toBeUndefined();
    expect(transferOf(apply).kind).toBe("cdb_apply");

    const redeem = await call("create_transfer", {
      idempotency_key: "transfer-kind-2",
      from_account_id: "cdb",
      to_account_id: "caixa",
      amount_cents: 4_000,
      occurred_on: "2026-12-17",
    });
    expect(redeem.isError).toBeUndefined();
    expect(transferOf(redeem).kind).toBe("cdb_redeem");

    const internal = await call("create_transfer", {
      idempotency_key: "transfer-kind-3",
      from_account_id: "caixa",
      to_account_id: "c6",
      amount_cents: 3_000,
      occurred_on: "2026-12-18",
    });
    expect(internal.isError).toBeUndefined();
    expect(transferOf(internal).kind).toBe("internal");

    const explicit = await call("create_transfer", {
      idempotency_key: "transfer-kind-4",
      from_account_id: "caixa",
      to_account_id: "c6",
      amount_cents: 1_000,
      occurred_on: "2026-12-18",
      kind: "internal",
    });
    expect(explicit.isError).toBeUndefined();
    expect(transferOf(explicit).kind).toBe("internal");
    expect(ledger.transfers).toHaveLength(4);
    expect(ledger.rows).toHaveLength(2 + 4 * 2);
  });

  it("rejects invalid inputs without persisting anything (never a single leg)", async () => {
    const { ledger, store } = setup();
    const baseKey = "transfer-invalid";

    const cases: { name: string; patch: Record<string, unknown>; expected: string }[] = [
      {
        name: "same account",
        patch: { to_account_id: "caixa" },
        expected: "different accounts",
      },
      {
        name: "unknown from account",
        patch: { from_account_id: "nao-existe" },
        expected: "does not exist",
      },
      {
        name: "unknown to account",
        patch: { to_account_id: "nao-existe" },
        expected: "does not exist",
      },
      {
        name: "inactive account",
        patch: { to_account_id: "velha" },
        expected: "not active",
      },
      {
        name: "zero amount",
        patch: { amount_cents: 0 },
        expected: "amount_cents",
      },
      {
        name: "negative amount",
        patch: { amount_cents: -100 },
        expected: "amount_cents",
      },
      {
        name: "float amount",
        patch: { amount_cents: 10.5 },
        expected: "amount_cents",
      },
      {
        name: "bad date",
        patch: { occurred_on: "16/12/2026" },
        expected: "occurred_on",
      },
      {
        name: "impossible date",
        patch: { occurred_on: "2026-02-30" },
        expected: "occurred_on",
      },
      {
        name: "bad kind",
        patch: { kind: "pix" },
        expected: "kind",
      },
      {
        name: "description too long",
        patch: { description: "x".repeat(201) },
        expected: "description",
      },
      {
        name: "missing from_account_id",
        patch: { from_account_id: undefined },
        expected: "from_account_id",
      },
    ];

    for (const [index, testCase] of cases.entries()) {
      const input: Record<string, unknown> = {
        idempotency_key: `${baseKey}-${index}`,
        ...BASE_TRANSFER,
        ...testCase.patch,
      };
      if (
        Object.hasOwn(testCase.patch, "from_account_id") &&
        testCase.patch.from_account_id === undefined
      ) {
        delete input.from_account_id;
      }
      const result = await call("create_transfer", input);
      expect(result.isError, testCase.name).toBe(true);
      expect(textOf(result), testCase.name).toContain(testCase.expected);
      expect(ledger.transfers, testCase.name).toHaveLength(0);
      expect(ledger.rows, testCase.name).toHaveLength(2);
      expect(store.rows(), testCase.name).toHaveLength(0);
    }

    // Another owner's account is invisible (owner-scoped lookup).
    const otherOwner = await call(
      "create_transfer",
      {
        idempotency_key: "transfer-other-owner",
        ...BASE_TRANSFER,
        to_account_id: "alheia",
      },
      WRITE_CONTEXT,
    );
    expect(otherOwner.isError).toBe(true);
    expect(textOf(otherOwner)).toContain("does not exist");
    expect(ledger.transfers).toHaveLength(0);

    // Read tokens are forbidden before validation/execution.
    const readToken = await call(
      "create_transfer",
      { idempotency_key: "transfer-read-token", ...BASE_TRANSFER },
      READ_CONTEXT,
    );
    expect(readToken.isError).toBe(true);
    expect(textOf(readToken)).toContain("403 Forbidden");

    // Missing idempotency_key is rejected by the write envelope.
    const missingKey = await call("create_transfer", { ...BASE_TRANSFER });
    expect(missingKey.isError).toBe(true);
    expect(store.rows()).toHaveLength(0);
    expect(ledger.transfers).toHaveLength(0);
  });

  it("dry_run validates and returns a preview without persisting", async () => {
    const { ledger, store } = setup();

    const preview = await call("create_transfer", {
      idempotency_key: "transfer-dry-run",
      dry_run: true,
      ...BASE_TRANSFER,
    });
    expect(preview.isError).toBeUndefined();
    expect(payloadOf(preview)).toMatchObject({ dryRun: true, action: "create" });
    expect(transferOf(preview)).toMatchObject({
      id: "(dry-run)",
      fromAccountId: "caixa",
      toAccountId: "cdb",
      amountCents: 20_000,
      kind: "cdb_apply",
    });
    const legs = legsOf(preview);
    expect(legs).toHaveLength(2);
    expect(legs[0]).toMatchObject({ id: "(dry-run)-out", direction: "out" });
    expect(legs[1]).toMatchObject({ id: "(dry-run)-in", direction: "in" });

    expect(ledger.transfers).toHaveLength(0);
    expect(ledger.rows).toHaveLength(2);
    expect(store.rows()).toHaveLength(0);
    expect((await balance(ledger)).availableCents).toBe(103_500);
  });
});

// ---------------------------------------------------------------- idempotency

describe("idempotency", () => {
  it("replays the stored pair for the same key + same payload without duplicating", async () => {
    const { ledger, store } = setup();
    const args = { idempotency_key: "transfer-idem-replay", ...BASE_TRANSFER };

    const first = await call("create_transfer", args);
    expect(first.isError).toBeUndefined();
    const second = await call("create_transfer", { ...args });
    const third = await call("create_transfer", {
      description: BASE_TRANSFER.description,
      amount_cents: BASE_TRANSFER.amount_cents,
      occurred_on: BASE_TRANSFER.occurred_on,
      to_account_id: BASE_TRANSFER.to_account_id,
      from_account_id: BASE_TRANSFER.from_account_id,
      kind: BASE_TRANSFER.kind,
      idempotency_key: "transfer-idem-replay",
    });

    expect(second.structuredContent).toEqual(first.structuredContent);
    expect(third.structuredContent).toEqual(first.structuredContent);
    expect(ledger.transfers).toHaveLength(1);
    expect(ledger.rows).toHaveLength(4);
    expect(ledger.legsOf(transferOf(first).id as string)).toHaveLength(2);
    expect(store.rows()).toHaveLength(1);
    expect(store.rows()[0]?.status).toBe("done");
  });

  it("answers 409 conflict when the same key carries a different payload", async () => {
    const { ledger } = setup();
    const first = await call("create_transfer", {
      idempotency_key: "transfer-idem-conflict",
      ...BASE_TRANSFER,
    });
    expect(first.isError).toBeUndefined();

    const conflict = await call("create_transfer", {
      idempotency_key: "transfer-idem-conflict",
      ...BASE_TRANSFER,
      amount_cents: 99_000,
    });
    expect(conflict.isError).toBe(true);
    expect(textOf(conflict)).toContain("409 Conflict");
    expect(ledger.transfers).toHaveLength(1);
    expect(ledger.rows).toHaveLength(4);
  });
});

// ------------------------------------------------------------------ atomicity

describe("atomicity", () => {
  it("a failure while writing leaves no header nor leg and releases the key for retry", async () => {
    const { ledger, store } = setup();
    ledger.failNext = true;

    const failed = await call("create_transfer", {
      idempotency_key: "transfer-atomic-retry",
      ...BASE_TRANSFER,
    });
    expect(failed.isError).toBe(true);
    expect(textOf(failed)).toContain("falha simulada");
    expect(ledger.transfers).toHaveLength(0);
    expect(ledger.rows).toHaveLength(2);
    expect(store.rows()).toHaveLength(0);
    expect((await balance(ledger)).availableCents).toBe(103_500);

    const retried = await call("create_transfer", {
      idempotency_key: "transfer-atomic-retry",
      ...BASE_TRANSFER,
    });
    expect(retried.isError).toBeUndefined();
    expect(ledger.transfers).toHaveLength(1);
    expect(ledger.rows).toHaveLength(4);
  });

  it("never reports success when persistence returns a single leg", async () => {
    const { ledger, store } = setup();
    ledger.returnSingleLeg = true;

    const broken = await call("create_transfer", {
      idempotency_key: "transfer-single-leg",
      ...BASE_TRANSFER,
    });
    expect(broken.isError).toBe(true);
    expect(textOf(broken)).toContain("perna única");
    expect(store.rows()).toHaveLength(0);
  });
});
