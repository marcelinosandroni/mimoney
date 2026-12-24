import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import type { BalanceAccount } from "@/lib/domain/balance";
import { createMemoryIdempotencyStore } from "@/lib/mcp/idempotency";
import {
  clearToolRegistry,
  listToolsForScope,
  registeredToolNames,
  type ToolContext,
  type ToolDefinition,
} from "@/lib/mcp/registry";
import {
  buildReadTools,
  type ReadSource,
  type SourceTransaction,
} from "@/lib/mcp/tools/read";
import { registerBuiltinTools } from "@/lib/mcp/tools/register";
import {
  type AccountWriteSource,
  buildWriteAccountTools,
  type StoredAccount,
} from "@/lib/mcp/tools/write-accounts";

/**
 * MIMONEY-MCP-02 — MCP account tools: `list_accounts` (read), `upsert_account`
 * and `delete_account` (write).
 *
 * Real tools over an in-memory source keyed by ownerId (every method filters by
 * owner, mirroring the Supabase sources). `list_accounts` runs the real
 * `computeBalance` domain, never a copy of the balance rule.
 */

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const TOKEN = "44444444-4444-4444-8444-444444444444";

const READ_CONTEXT: ToolContext = { tokenId: TOKEN, ownerId: OWNER_A, scope: "read" };
const WRITE_CONTEXT: ToolContext = { tokenId: TOKEN, ownerId: OWNER_A, scope: "write" };
const WRITE_CONTEXT_B: ToolContext = {
  tokenId: "55555555-5555-4555-8555-555555555555",
  ownerId: OWNER_B,
  scope: "write",
};

// --------------------------------------------------------------- memory store

interface TransferLeg {
  fromAccountId: string;
  toAccountId: string;
}

function makeStore(seed?: {
  accounts?: Record<string, StoredAccount[]>;
  transactions?: Record<string, SourceTransaction[]>;
  transfers?: Record<string, TransferLeg[]>;
}) {
  const accounts = new Map<string, StoredAccount[]>();
  const transactions = new Map<string, SourceTransaction[]>();
  const transfers = new Map<string, TransferLeg[]>();
  for (const [owner, rows] of Object.entries(seed?.accounts ?? {})) {
    accounts.set(
      owner,
      rows.map((row) => ({ ...row })),
    );
  }
  for (const [owner, rows] of Object.entries(seed?.transactions ?? {})) {
    transactions.set(
      owner,
      rows.map((row) => ({ ...row })),
    );
  }
  for (const [owner, rows] of Object.entries(seed?.transfers ?? {})) {
    transfers.set(
      owner,
      rows.map((row) => ({ ...row })),
    );
  }

  const accountSource: AccountWriteSource = {
    async accounts(ownerId) {
      return [...(accounts.get(ownerId) ?? [])]
        .map((account) => ({ ...account }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async getAccount(ownerId, accountId) {
      const found = (accounts.get(ownerId) ?? []).find((row) => row.id === accountId);
      return found ? { ...found } : null;
    },
    async insertAccount(ownerId, account) {
      const list = accounts.get(ownerId) ?? [];
      if (list.some((row) => row.id === account.id)) {
        throw new Error("duplicate key value violates unique constraint (id) (23505)");
      }
      if (list.some((row) => row.name === account.name)) {
        throw new Error(
          "duplicate key value violates unique constraint (owner_id,name) (23505)",
        );
      }
      list.push({ ...account });
      accounts.set(ownerId, list);
    },
    async updateAccount(ownerId, account) {
      const list = accounts.get(ownerId) ?? [];
      const index = list.findIndex((row) => row.id === account.id);
      if (index < 0)
        throw new Error(`account ${account.id} não encontrada para atualizar`);
      const current = list[index] as StoredAccount;
      list[index] = {
        ...current,
        name: account.name,
        kind: account.kind,
        usable: account.usable,
        outsideBalance: account.outsideBalance,
        openingCents: account.openingCents,
      };
    },
    async countLinked(ownerId, accountId) {
      return {
        transactions: (transactions.get(ownerId) ?? []).filter(
          (row) => row.accountId === accountId,
        ).length,
        transfers: (transfers.get(ownerId) ?? []).filter(
          (row) => row.fromAccountId === accountId || row.toAccountId === accountId,
        ).length,
      };
    },
    async deleteAccount(ownerId, accountId) {
      const list = accounts.get(ownerId) ?? [];
      const index = list.findIndex((row) => row.id === accountId);
      if (index < 0) throw new Error(`account ${accountId} não encontrada para excluir`);
      list.splice(index, 1);
    },
  };

  const readSource: ReadSource = {
    async accounts(ownerId): Promise<BalanceAccount[]> {
      return (accounts.get(ownerId) ?? [])
        .filter((row) => row.isActive)
        .map((row) => ({
          id: row.id,
          name: row.name,
          kind: row.kind,
          usable: row.usable,
          outside_balance: row.outsideBalance,
          opening_cents: row.openingCents,
        }));
    },
    async transactions(ownerId) {
      return (transactions.get(ownerId) ?? []).map((row) => ({ ...row }));
    },
    async bills() {
      return [];
    },
    async salary() {
      return null;
    },
  };

  return {
    accounts,
    transactions,
    transfers,
    accountSource,
    readSource,
    addTransaction(ownerId: string, row: SourceTransaction) {
      const list = transactions.get(ownerId) ?? [];
      list.push(row);
      transactions.set(ownerId, list);
    },
    addTransfer(ownerId: string, leg: TransferLeg) {
      const list = transfers.get(ownerId) ?? [];
      list.push(leg);
      transfers.set(ownerId, list);
    },
  };
}

function tx(overrides: Partial<SourceTransaction>): SourceTransaction {
  return {
    id: "tx-1",
    occurredOn: "2026-12-10",
    accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    accountName: "Caixa",
    direction: "out",
    amountCents: 2_500,
    categoryId: null,
    categoryName: null,
    description: "Compra",
    detail: null,
    isRefund: false,
    refundOfId: null,
    transferId: null,
    source: "manual",
    ...overrides,
  };
}

function baseAccount(overrides: Partial<StoredAccount>): StoredAccount {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    name: "Caixa",
    kind: "cash",
    usable: true,
    outsideBalance: false,
    openingCents: 0,
    isActive: true,
    ...overrides,
  };
}

function makeTools(store: ReturnType<typeof makeStore>) {
  const store_ = createMemoryIdempotencyStore();
  const writeTools = buildWriteAccountTools(store.accountSource, { store: store_ });
  const readTools = buildReadTools(store.readSource, { today: () => "2026-12-24" });
  const all = [...writeTools, ...readTools];
  const get = (name: string): ToolDefinition => {
    const tool = all.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool;
  };
  return { idempotency: store_, get };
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

interface AccountView {
  id: string;
  name: string;
  kind: string;
  usable: boolean;
  outsideBalance: boolean;
  openingCents: number;
  transactionsCents: number;
  balanceCents: number;
  balanceBrl: string;
  bucket: string;
}

function accountsOf(result: CallToolResult | undefined): AccountView[] {
  return (payloadOf(result).accounts ?? []) as AccountView[];
}

// ---------------------------------------------------------------------- tests

describe("upsert_account + list_accounts", () => {
  it("creates a new account and list_accounts shows it with the domain balance", async () => {
    const store = makeStore();
    const { get } = makeTools(store);

    const created = await get("upsert_account").handler(
      {
        name: "Caixa",
        kind: "cash",
        opening_cents: 12_500,
        idempotency_key: "acc-create-0001",
      },
      WRITE_CONTEXT,
    );
    expect(created.isError).toBeFalsy();
    const createdPayload = payloadOf(created);
    expect(createdPayload.created).toBe(true);
    expect(createdPayload.updated).toBe(false);
    expect(createdPayload.dryRun).toBe(false);
    const account = createdPayload.account as { id: string; usable: boolean };
    expect(account.usable).toBe(true);

    const listed = await get("list_accounts").handler(
      { date: "2026-12-24" },
      READ_CONTEXT,
    );
    expect(listed.isError).toBeFalsy();
    const listPayload = payloadOf(listed);
    expect(listPayload.count).toBe(1);
    expect(listPayload.availableCents).toBe(12_500);
    const [row] = accountsOf(listed);
    expect(row).toMatchObject({
      id: account.id,
      name: "Caixa",
      kind: "cash",
      usable: true,
      outsideBalance: false,
      openingCents: 12_500,
      transactionsCents: 0,
      balanceCents: 12_500,
      bucket: "available",
    });

    // A ledger row on the account moves the balance (balance.ts, not a copy).
    store.addTransaction(OWNER_A, tx({ accountId: account.id, amountCents: 2_500 }));
    const after = accountsOf(
      await get("list_accounts").handler({ date: "2026-12-24" }, READ_CONTEXT),
    );
    expect(after[0]?.transactionsCents).toBe(-2_500);
    expect(after[0]?.balanceCents).toBe(10_000);
    // A future-dated transaction does not count as of the query date.
    const earlier = accountsOf(
      await get("list_accounts").handler({ date: "2026-12-01" }, READ_CONTEXT),
    );
    expect(earlier[0]?.balanceCents).toBe(12_500);
  });

  it("edits an existing account (id) preserving unmanaged columns and rejecting duplicate names", async () => {
    const store = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            name: "Caixa",
            openingCents: 500,
          }),
          baseAccount({
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            name: "C6",
            kind: "bank",
          }),
        ],
      },
    });
    const { get } = makeTools(store);

    const edited = await get("upsert_account").handler(
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        name: "Caixa em casa",
        kind: "liquidity",
        usable: false,
        outside_balance: true,
        opening_cents: 1_000,
        idempotency_key: "acc-edit-0001",
      },
      WRITE_CONTEXT,
    );
    expect(edited.isError).toBeFalsy();
    const payload = payloadOf(edited);
    expect(payload.created).toBe(false);
    expect(payload.updated).toBe(true);
    const stored = store.accounts
      .get(OWNER_A)
      ?.find((row) => row.id === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    expect(stored).toMatchObject({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      name: "Caixa em casa",
      kind: "liquidity",
      usable: false,
      outsideBalance: true,
      openingCents: 1_000,
      isActive: true,
    });

    // Outside bucket in list_accounts; not part of available.
    const listed = payloadOf(
      await get("list_accounts").handler({ date: "2026-12-24" }, READ_CONTEXT),
    );
    expect(listed.availableCents).toBe(0);
    const row = accountsOf(
      await get("list_accounts").handler({ date: "2026-12-24" }, READ_CONTEXT),
    ).find((candidate) => candidate.id === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    expect(row?.bucket).toBe("outside");
    expect(row?.balanceCents).toBe(1_000);

    // Renaming onto another account's name is refused.
    const duplicate = await get("upsert_account").handler(
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        name: "C6",
        kind: "cash",
        idempotency_key: "acc-edit-0002",
      },
      WRITE_CONTEXT,
    );
    expect(duplicate.isError).toBe(true);
    expect(textOf(duplicate)).toContain('Já existe uma conta com o nome "C6"');

    // Id of another owner (or unknown) is "not found".
    const unknown = await get("upsert_account").handler(
      {
        id: "99999999-9999-4999-8999-999999999999",
        name: "Fantasma",
        kind: "cash",
        idempotency_key: "acc-edit-0003",
      },
      WRITE_CONTEXT,
    );
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("Conta não encontrada");
  });

  it("rejects invalid input and cards are not creatable via MCP", async () => {
    const store = makeStore();
    const { get } = makeTools(store);

    const card = await get("upsert_account").handler(
      { name: "VA", kind: "card", idempotency_key: "acc-invalid-0001" },
      WRITE_CONTEXT,
    );
    expect(card.isError).toBe(true);
    expect(textOf(card)).toContain("Parâmetros inválidos");

    const negative = await get("upsert_account").handler(
      {
        name: "Caixa",
        kind: "cash",
        opening_cents: -100,
        idempotency_key: "acc-invalid-0002",
      },
      WRITE_CONTEXT,
    );
    expect(negative.isError).toBe(true);

    const noKey = await get("upsert_account").handler(
      { name: "Caixa", kind: "cash" },
      WRITE_CONTEXT,
    );
    expect(noKey.isError).toBe(true);
    expect(textOf(noKey)).toContain("idempotency_key");

    expect(store.accounts.get(OWNER_A) ?? []).toHaveLength(0);
  });

  it("dry_run:true previews and writes nothing", async () => {
    const store = makeStore();
    const { get, idempotency } = makeTools(store);

    const preview = await get("upsert_account").handler(
      {
        name: "Nova",
        kind: "bank",
        opening_cents: 7_000,
        dry_run: true,
        idempotency_key: "acc-dry-0001",
      },
      WRITE_CONTEXT,
    );
    expect(preview.isError).toBeFalsy();
    const payload = payloadOf(preview);
    expect(payload.dryRun).toBe(true);
    expect((payload.account as { name: string }).name).toBe("Nova");
    expect(store.accounts.get(OWNER_A) ?? []).toHaveLength(0);
    // dry_run never claims an idempotency key.
    expect(idempotency.rows()).toHaveLength(0);

    await get("upsert_account").handler(
      {
        id: "acc-dry",
        name: "Nova",
        kind: "bank",
        dry_run: true,
        idempotency_key: "acc-dry-0002",
      },
      WRITE_CONTEXT,
    );
    expect(store.accounts.get(OWNER_A) ?? []).toHaveLength(0);
  });
});

describe("idempotency (replay / 409)", () => {
  it("replays the stored result for the same key+payload and 409s on a different payload", async () => {
    const store = makeStore();
    const { get, idempotency } = makeTools(store);
    const args = {
      name: "Poupança",
      kind: "liquidity",
      opening_cents: 50_000,
      idempotency_key: "acc-idem-0001",
    };

    const first = await get("upsert_account").handler(args, WRITE_CONTEXT);
    expect(first.isError).toBeFalsy();
    const replay = await get("upsert_account").handler(args, WRITE_CONTEXT);
    expect(replay.isError).toBeFalsy();
    expect(payloadOf(replay)).toEqual(payloadOf(first));
    // Only ONE account was created, and only one idempotency row exists.
    expect(store.accounts.get(OWNER_A) ?? []).toHaveLength(1);
    expect(idempotency.rows()).toHaveLength(1);

    const conflicted = await get("upsert_account").handler(
      { ...args, name: "Poupança 2" },
      WRITE_CONTEXT,
    );
    expect(conflicted.isError).toBe(true);
    expect(textOf(conflicted)).toContain("409 Conflict");
    expect(store.accounts.get(OWNER_A) ?? []).toHaveLength(1);
  });

  it("releases the claim when the write fails so a corrected retry with the same key runs", async () => {
    const store = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", name: "Caixa" }),
        ],
      },
    });
    const { get } = makeTools(store);

    const blocked = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        idempotency_key: "acc-idem-0002",
      },
      WRITE_CONTEXT,
    );
    // empty account deletes fine; instead use an invalid duplicate name retry
    expect(blocked.isError).toBeFalsy();

    const store2 = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", name: "Caixa" }),
          baseAccount({
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            name: "C6",
            kind: "bank",
          }),
        ],
      },
    });
    const tools2 = makeTools(store2);
    const failed = await tools2
      .get("upsert_account")
      .handler(
        { name: "C6", kind: "cash", idempotency_key: "acc-idem-0003" },
        WRITE_CONTEXT,
      );
    expect(failed.isError).toBe(true);
    const retried = await tools2
      .get("upsert_account")
      .handler(
        { name: "C6 novo", kind: "cash", idempotency_key: "acc-idem-0003" },
        WRITE_CONTEXT,
      );
    expect(retried.isError).toBeFalsy();
    expect(store2.accounts.get(OWNER_A) ?? []).toHaveLength(3);
  });
});

describe("delete_account", () => {
  it("deletes an empty account", async () => {
    const store = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", name: "Caixa" }),
          baseAccount({
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            name: "C6",
            kind: "bank",
          }),
        ],
      },
    });
    const { get } = makeTools(store);

    const deleted = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        idempotency_key: "acc-del-0001",
      },
      WRITE_CONTEXT,
    );
    expect(deleted.isError).toBeFalsy();
    expect(payloadOf(deleted)).toMatchObject({
      dryRun: false,
      deleted: true,
      accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      name: "Caixa",
    });
    expect((store.accounts.get(OWNER_A) ?? []).map((row) => row.id)).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    ]);
  });

  it("refuses to delete an account with a transaction and leaves the row intact", async () => {
    const store = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", name: "Caixa" }),
        ],
      },
      transactions: {
        [OWNER_A]: [
          tx({ id: "tx-1", accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" }),
          tx({
            id: "tx-2",
            accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            accountName: "Caixa",
          }),
        ],
      },
    });
    const { get } = makeTools(store);

    const blocked = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        idempotency_key: "acc-del-0002",
      },
      WRITE_CONTEXT,
    );
    expect(blocked.isError).toBe(true);
    const message = textOf(blocked);
    expect(message).toContain("delete_account bloqueado");
    expect(message).toContain('conta "Caixa"');
    expect(message).toContain("2 lançamentos");
    expect(message).toContain("Exclua os lançamentos/transferências");
    expect((store.accounts.get(OWNER_A) ?? []).map((row) => row.id)).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    ]);
  });

  it("refuses to delete an account tied to a transfer (either leg)", async () => {
    const store = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", name: "Caixa" }),
          baseAccount({
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            name: "CDB",
            kind: "liquidity",
          }),
        ],
      },
      transfers: {
        [OWNER_A]: [
          {
            fromAccountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            toAccountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
          },
        ],
      },
    });
    const { get } = makeTools(store);

    const blockedFrom = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        idempotency_key: "acc-del-0003",
      },
      WRITE_CONTEXT,
    );
    expect(blockedFrom.isError).toBe(true);
    expect(textOf(blockedFrom)).toContain("1 transferência");

    const blockedTo = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        idempotency_key: "acc-del-0004",
      },
      WRITE_CONTEXT,
    );
    expect(blockedTo.isError).toBe(true);
    expect(textOf(blockedTo)).toContain("1 transferência");
    expect(store.accounts.get(OWNER_A) ?? []).toHaveLength(2);
  });

  it("dry_run:true previews the delete without removing and still validates links", async () => {
    const store = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", name: "Caixa" }),
          baseAccount({
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            name: "Cheia",
            kind: "bank",
          }),
        ],
      },
      transactions: {
        [OWNER_A]: [
          tx({ id: "tx-1", accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2" }),
        ],
      },
    });
    const { get } = makeTools(store);

    const preview = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        dry_run: true,
        idempotency_key: "acc-del-0005",
      },
      WRITE_CONTEXT,
    );
    expect(preview.isError).toBeFalsy();
    expect(payloadOf(preview)).toMatchObject({ dryRun: true, deleted: true });
    expect((store.accounts.get(OWNER_A) ?? []).map((row) => row.id)).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    ]);

    const blocked = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        dry_run: true,
        idempotency_key: "acc-del-0006",
      },
      WRITE_CONTEXT,
    );
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain("1 lançamento");
  });
});

describe("multi-tenant isolation (owner filter in the source)", () => {
  it("token B cannot list, edit or delete owner A's account", async () => {
    const store = makeStore({
      accounts: {
        [OWNER_A]: [
          baseAccount({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1", name: "Caixa A" }),
        ],
        [OWNER_B]: [
          baseAccount({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2", name: "Carteira B" }),
        ],
      },
    });
    const { get } = makeTools(store);

    const listedB = await get("list_accounts").handler({}, WRITE_CONTEXT_B);
    expect(listedB.isError).toBeFalsy();
    expect(accountsOf(listedB).map((row) => row.id)).toEqual([
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
    ]);
    expect(JSON.stringify(payloadOf(listedB))).not.toContain("Caixa A");

    const editB = await get("upsert_account").handler(
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
        name: "Hackeada por B",
        kind: "cash",
        idempotency_key: "acc-iso-0001",
      },
      WRITE_CONTEXT_B,
    );
    expect(editB.isError).toBe(true);
    expect(textOf(editB)).toContain("Conta não encontrada");
    expect(store.accounts.get(OWNER_A)?.[0]?.name).toBe("Caixa A");

    const deleteB = await get("delete_account").handler(
      {
        account_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
        idempotency_key: "acc-iso-0002",
      },
      WRITE_CONTEXT_B,
    );
    expect(deleteB.isError).toBe(true);
    expect(textOf(deleteB)).toContain("Conta não encontrada");
    expect((store.accounts.get(OWNER_A) ?? []).map((row) => row.id)).toEqual([
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
    ]);
  });

  it("a read token cannot call the account write tools (403), while list_accounts is read", async () => {
    const store = makeStore();
    const { get } = makeTools(store);

    const upsert = await get("upsert_account").handler(
      { name: "Caixa", kind: "cash", idempotency_key: "acc-scope-0001" },
      READ_CONTEXT,
    );
    expect(upsert.isError).toBe(true);
    expect(textOf(upsert)).toContain("403 Forbidden");

    const remove = await get("delete_account").handler(
      {
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        idempotency_key: "acc-scope-0002",
      },
      READ_CONTEXT,
    );
    expect(remove.isError).toBe(true);
    expect(textOf(remove)).toContain("403 Forbidden");

    expect(get("list_accounts").scope).toBe("read");
    expect(get("upsert_account").scope).toBe("write");
    expect(get("delete_account").scope).toBe("write");
  });
});

describe("registry — MIMONEY-MCP-02 account tools", () => {
  it("registers list_accounts (read) and upsert_account/delete_account (write)", () => {
    clearToolRegistry();
    registerBuiltinTools();
    const names = registeredToolNames();
    for (const name of ["list_accounts", "upsert_account", "delete_account"]) {
      expect(names).toContain(name);
    }
    const readNames = listToolsForScope("read").map((tool) => tool.name);
    expect(readNames).toContain("list_accounts");
    expect(readNames).not.toContain("upsert_account");
    expect(readNames).not.toContain("delete_account");
    const writeNames = listToolsForScope("write").map((tool) => tool.name);
    for (const name of ["list_accounts", "upsert_account", "delete_account"]) {
      expect(writeNames).toContain(name);
    }
    clearToolRegistry();
  });
});
