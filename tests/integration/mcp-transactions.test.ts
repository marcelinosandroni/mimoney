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
const email = `mcp-tx-${suffix}@example.com`;
const password = `s3nha-forte-${suffix}`;
const TOKEN = randomUUID();

let userId = "";
let ownerId = "";
let cashAccountId = "";
let bankAccountId = "";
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

function transactionOf(result: CallToolResult): Record<string, unknown> {
  return payloadOf(result).transaction as Record<string, unknown>;
}

const writeCtx = () => ({
  tokenId: TOKEN,
  ownerId,
  scope: "write" as const,
  tokenName: `it-tx-${suffix}`,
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

// Opt-in against the LOCAL Supabase stack (never production). Run with:
//   eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' \
//     | sed -e 's/^API_URL=/export LOCAL_API_URL=/' \
//           -e 's/^ANON_KEY=/export LOCAL_ANON_KEY=/' \
//           -e 's/^SERVICE_ROLE_KEY=/export LOCAL_SERVICE_ROLE_KEY=/' )"
//   pnpm vitest run tests/integration/mcp-transactions.test.ts
//
// TASK-4.2 acceptance criteria against REAL Postgres + the REAL registered
// tools (production Supabase read/write sources, idempotency sink and audit
// dispatcher): create changes get_balance; update fixes the amount; delete
// reverts it; every call is audited; dry_run persists nothing; a transfer leg
// cannot be edited one-sided and its delete removes the whole pair.
describe.skipIf(!LOCAL_ENV_READY)(
  "local DB: MCP transactions create/update/delete",
  () => {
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
        name: `it-tx-${suffix}`,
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
      if (cash.error || !cash.data)
        throw new Error(`cash account: ${cash.error?.message}`);
      cashAccountId = (cash.data as { id: string }).id;

      const bank = await adminClient
        .from("accounts")
        .insert({
          owner_id: ownerId,
          name: `Banco ${suffix}`,
          kind: "bank",
          opening_cents: 0,
        })
        .select("id")
        .single();
      if (bank.error || !bank.data)
        throw new Error(`bank account: ${bank.error?.message}`);
      bankAccountId = (bank.data as { id: string }).id;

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

      // Importing the registry self-registers the builtin tools (read + write)
      // with lazy sources, which resolve to the mocked adminClient above.
      await import("@/lib/mcp/registry");
    });

    afterAll(async () => {
      if (ownerId) {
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

    it("create changes get_balance, update fixes the amount, delete reverts — all audited", async () => {
      const before = await call("get_balance", { date: "2026-12-18" }, readCtx());
      expect(before.isError).toBeUndefined();
      expect(payloadOf(before).availableCents).toBe(100_000);

      const createArgs = {
        idempotency_key: `tx-create-${suffix}`,
        occurred_on: "2026-12-18",
        account_id: cashAccountId,
        direction: "out",
        amount_cents: 2_500,
        category_id: outCategoryId,
        description: "Mercado integração",
      };
      const created = await call("create_transaction", createArgs);
      expect(created.isError).toBeUndefined();
      const createdTx = transactionOf(created);
      expect(createdTx).toMatchObject({
        occurredOn: "2026-12-18",
        accountId: cashAccountId,
        direction: "out",
        amountCents: 2_500,
        description: "Mercado integração",
        source: "manual",
        transferId: null,
      });
      expect(typeof createdTx.id).toBe("string");
      const txId = createdTx.id as string;

      // Retry with the same key replays the stored result and inserts nothing.
      const retried = await call("create_transaction", createArgs);
      expect(retried.isError).toBeUndefined();
      expect(retried).toEqual(created);
      expect(await txCount()).toBe(1);

      const afterCreate = await call("get_balance", { date: "2026-12-18" }, readCtx());
      expect(payloadOf(afterCreate).availableCents).toBe(97_500);

      const updated = await call("update_transaction", {
        idempotency_key: `tx-update-${suffix}`,
        id: txId,
        amount_cents: 3_000,
      });
      expect(updated.isError).toBeUndefined();
      expect(transactionOf(updated).amountCents).toBe(3_000);
      const afterUpdate = await call("get_balance", { date: "2026-12-18" }, readCtx());
      expect(payloadOf(afterUpdate).availableCents).toBe(97_000);

      const deleted = await call("delete_transaction", {
        idempotency_key: `tx-delete-${suffix}`,
        id: txId,
      });
      expect(deleted.isError).toBeUndefined();
      expect(payloadOf(deleted)).toMatchObject({ deleted: true, id: txId });
      const afterDelete = await call("get_balance", { date: "2026-12-18" }, readCtx());
      expect(payloadOf(afterDelete).availableCents).toBe(100_000);
      expect(await txCount()).toBe(0);

      // One real audit_log row per write call (idempotency key in its own
      // column, redacted in params, dry_run=false, ok=true).
      const audit = await adminClient
        .from("audit_log")
        .select("tool, ok, dry_run, idempotency_key, params, result_summary")
        .eq("owner_id", ownerId)
        .in("idempotency_key", [
          createArgs.idempotency_key,
          `tx-update-${suffix}`,
          `tx-delete-${suffix}`,
        ]);
      expect(audit.error).toBeNull();
      // 4 rows: create + its idempotent retry (audited per call, replay included)
      // + update + delete.
      expect(audit.data).toHaveLength(4);
      const rows = audit.data ?? [];
      const createRows = rows.filter(
        (row) => row.idempotency_key === createArgs.idempotency_key,
      );
      expect(createRows).toHaveLength(2);
      expect(createRows.every((row) => row.tool === "create_transaction")).toBe(true);
      const byKey = new Map(rows.map((row) => [row.idempotency_key as string, row]));
      expect(byKey.get(`tx-update-${suffix}`)?.tool).toBe("update_transaction");
      expect(byKey.get(`tx-delete-${suffix}`)?.tool).toBe("delete_transaction");
      for (const row of audit.data ?? []) {
        expect(row.ok).toBe(true);
        expect(row.dry_run).toBe(false);
        expect(row.result_summary).toBeTruthy();
        const params = (row.params ?? {}) as Record<string, unknown>;
        expect(params.idempotency_key).toBe("[REDACTED]");
      }

      const totalAudit = await adminClient
        .from("audit_log")
        .select("id", { count: "exact", head: true })
        .eq("owner_id", ownerId);
      expect(totalAudit.error).toBeNull();
      expect(totalAudit.count).toBe(callCount);

      const idem = await adminClient
        .from("mcp_idempotency")
        .select("status", { count: "exact" })
        .eq("owner_id", ownerId);
      expect(idem.error).toBeNull();
      expect(idem.data).toHaveLength(3);
      expect(idem.data?.every((row) => row.status === "done")).toBe(true);
    });

    it("dry_run previews without persisting (0 rows, 0 idempotency claims) and is audited as dry_run=true", async () => {
      const key = `tx-dry-${suffix}`;
      const preview = await call("create_transaction", {
        idempotency_key: key,
        dry_run: true,
        occurred_on: "2026-12-18",
        account_id: cashAccountId,
        direction: "out",
        amount_cents: 9_999,
        description: "Não persistir",
      });
      expect(preview.isError).toBeUndefined();
      expect(payloadOf(preview).dryRun).toBe(true);
      expect(transactionOf(preview).amountCents).toBe(9_999);
      expect(await txCount()).toBe(0);

      const balance = await call("get_balance", { date: "2026-12-18" }, readCtx());
      expect(payloadOf(balance).availableCents).toBe(100_000);

      const idem = await adminClient
        .from("mcp_idempotency")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("idempotency_key", key);
      expect(idem.error).toBeNull();
      expect(idem.data).toHaveLength(0);

      const audit = await adminClient
        .from("audit_log")
        .select("tool, ok, dry_run, idempotency_key")
        .eq("owner_id", ownerId)
        .eq("idempotency_key", key)
        .single();
      expect(audit.error).toBeNull();
      expect(audit.data).toMatchObject({
        tool: "create_transaction",
        ok: true,
        dry_run: true,
        idempotency_key: key,
      });
    });

    it("transfer leg: update is refused, delete removes the whole pair and reverts the balance", async () => {
      const transfer = await adminClient.rpc("create_transfer", {
        p_from_account_id: cashAccountId,
        p_to_account_id: bankAccountId,
        p_amount_cents: 500,
        p_kind: "internal",
        p_occurred_on: "2026-12-18",
        p_owner_id: ownerId,
      });
      if (transfer.error || !transfer.data) {
        throw new Error(`create_transfer: ${transfer.error?.message}`);
      }
      const transferRow = transfer.data as { id: string };
      const legs = await adminClient
        .from("transactions")
        .select("id, direction, account_id")
        .eq("owner_id", ownerId)
        .eq("transfer_id", transferRow.id);
      expect(legs.error).toBeNull();
      expect(legs.data).toHaveLength(2);
      const outLegId = (legs.data ?? []).find(
        (leg) => (leg as { direction: string }).direction === "out",
      )?.id as string;

      const attempt = await call("update_transaction", {
        idempotency_key: `tx-leg-update-${suffix}`,
        id: outLegId,
        amount_cents: 600,
      });
      expect(attempt.isError).toBe(true);
      expect(textOf(attempt)).toContain("perna de transferência");
      const unchanged = await adminClient
        .from("transactions")
        .select("amount_cents")
        .eq("id", outLegId)
        .single();
      expect(unchanged.data).toEqual({ amount_cents: 500 });

      const deleteKey = `tx-leg-delete-${suffix}`;
      const removed = await call("delete_transaction", {
        idempotency_key: deleteKey,
        id: outLegId,
      });
      expect(removed.isError).toBeUndefined();
      expect(payloadOf(removed)).toMatchObject({
        deleted: true,
        legsDeleted: 2,
        transferDeleted: true,
      });

      const gone = await adminClient
        .from("transactions")
        .select("id")
        .eq("owner_id", ownerId);
      expect(gone.data).toHaveLength(0);
      const transfersLeft = await adminClient
        .from("transfers")
        .select("id")
        .eq("owner_id", ownerId);
      expect(transfersLeft.data).toHaveLength(0);
      const balance = await call("get_balance", { date: "2026-12-18" }, readCtx());
      expect(payloadOf(balance).availableCents).toBe(100_000);

      const failedAudit = await adminClient
        .from("audit_log")
        .select("tool, ok, error")
        .eq("owner_id", ownerId)
        .eq("idempotency_key", `tx-leg-update-${suffix}`)
        .single();
      expect(failedAudit.error).toBeNull();
      expect(failedAudit.data).toMatchObject({ tool: "update_transaction", ok: false });
      expect(String((failedAudit.data as { error?: string }).error ?? "")).toContain(
        "perna de transferência",
      );
    });

    it("read token -> 403 on create_transaction and nothing is persisted", async () => {
      const forbidden = await call(
        "create_transaction",
        {
          idempotency_key: `tx-read-${suffix}`,
          occurred_on: "2026-12-18",
          account_id: cashAccountId,
          direction: "out",
          amount_cents: 100,
          description: "read token",
        },
        readCtx(),
      );
      expect(forbidden.isError).toBe(true);
      expect(textOf(forbidden)).toContain("403 Forbidden");
      expect(await txCount()).toBe(0);
    });
  },
);
