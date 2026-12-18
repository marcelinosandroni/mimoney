import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const API_URL = process.env.LOCAL_API_URL ?? "";
const SERVICE = process.env.LOCAL_SERVICE_ROLE_KEY ?? "";
const LOCAL_ENV_READY = Boolean(API_URL && SERVICE);

const adminClient = createClient(
  API_URL || "http://127.0.0.1:54321",
  SERVICE || "dummy",
  {
    auth: { persistSession: false, autoRefreshToken: false },
  },
);

vi.mock("@/lib/server/supabase/admin", () => ({ supabaseAdmin: adminClient }));

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const FIXTURES = resolve(REPO_ROOT, "tests/fixtures/financeiro");
const caixaCsv = readFileSync(resolve(FIXTURES, "extrato-2026-12.csv"), "utf8");
const caixaBase64 = Buffer.from(caixaCsv, "utf8").toString("base64");
const aleloCsv = readFileSync(resolve(FIXTURES, "extrato-2026-alelo.csv"), "utf8");

const suffix = Date.now().toString(36);
const email = `mcp-import-${suffix}@example.com`;
const password = `s3nha-forte-${suffix}`;
const TOKEN = randomUUID();
const BILL_ID = `galinhas-jean-${suffix}`;

let userId = "";
let ownerId = "";
let callCount = 0;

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
  tokenName: `it-import-${suffix}`,
});

async function call(name: string, input: unknown): Promise<CallToolResult> {
  const { findTool } = await import("@/lib/mcp/registry");
  const tool = findTool(name);
  if (!tool) throw new Error(`tool not registered: ${name}`);
  callCount += 1;
  return tool.handler(input, writeCtx());
}

async function countFor(table: string, owner = ownerId): Promise<number> {
  const { count, error } = await adminClient
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("owner_id", owner);
  if (error) throw new Error(`${table} count: ${error.message}`);
  return count ?? 0;
}

// Opt-in against the LOCAL Supabase stack (never production). Run with:
//   eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' \
//     | sed -e 's/^API_URL=/export LOCAL_API_URL=/' \
//           -e 's/^ANON_KEY=/export LOCAL_ANON_KEY=/' \
//           -e 's/^SERVICE_ROLE_KEY=/export LOCAL_SERVICE_ROLE_KEY=/' )"
//   pnpm vitest run tests/integration/mcp-import.test.ts
//
// TASK-4.5 acceptance criteria against REAL Postgres + the REAL registered
// tools (production Supabase import source, idempotency sink and audit
// dispatcher): fixture import 1× → 70 new; 2× → 0 new / 70 duplicates; batch
// rows recorded; §3.14 galinhas bill reconciled (pago + paid_transaction_id);
// compute_payroll → 242293; every call audited with csv_base64 omitted.
describe.skipIf(!LOCAL_ENV_READY)(
  "local DB: MCP import_extrato + compute_payroll",
  () => {
    beforeAll(async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = API_URL;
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
        name: `it-import-${suffix}`,
        token_hash: tokenHash,
        scope: "write",
      });
      if (token.error) throw new Error(`mcp_tokens insert: ${token.error.message}`);

      // Accounts required by the import service: Caixa (cash) for the caixa CSV
      // and one card per card_mask present in the Alelo fixture.
      const accounts = await adminClient.from("accounts").insert([
        { owner_id: ownerId, name: "Caixa", kind: "cash", opening_cents: 0 },
        {
          owner_id: ownerId,
          name: "VA",
          kind: "card",
          card_mask: "5011",
          opening_cents: 0,
        },
        {
          owner_id: ownerId,
          name: "POD",
          kind: "card",
          card_mask: "7059",
          opening_cents: 0,
        },
        {
          owner_id: ownerId,
          name: "VR",
          kind: "card",
          card_mask: "0012",
          opening_cents: 0,
        },
        {
          owner_id: ownerId,
          name: "Cartão antigo",
          kind: "card",
          card_mask: "0014",
          opening_cents: 0,
        },
      ]);
      if (accounts.error) throw new Error(`accounts insert: ${accounts.error.message}`);

      // §3.14: open bill already paid by the 18/12 R$ 110 out row in the CSV.
      const bill = await adminClient.from("bills").insert({
        id: BILL_ID,
        owner_id: ownerId,
        kind: "pagar",
        description: "3 galinhas + 1 galo (restante)",
        amount_min_cents: 11_000,
        amount_max_cents: 11_000,
        precision: "exact",
        due_on: "2026-12-18",
        status: "aberto",
        recurrence: "none",
        priority: 2,
      });
      if (bill.error) throw new Error(`bill insert: ${bill.error.message}`);

      await import("@/lib/mcp/registry");
    });

    afterAll(async () => {
      if (ownerId) {
        await adminClient.from("import_batches").delete().eq("owner_id", ownerId);
        await adminClient.from("transactions").delete().eq("owner_id", ownerId);
        await adminClient.from("bills").delete().eq("owner_id", ownerId);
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

    it("dry_run previews 70 new rows and persists nothing (no batch, no transactions, no idempotency)", async () => {
      const key = `import-dry-${suffix}`;
      const result = await call("import_extrato", {
        idempotency_key: key,
        dry_run: true,
        kind: "caixa",
        csv_base64: caixaBase64,
        filename: "extrato-2026-12.csv",
      });
      expect(result.isError).toBeUndefined();
      expect(payloadOf(result)).toMatchObject({
        dryRun: true,
        persisted: false,
        kind: "caixa",
        lines: 70,
        wouldImport: 70,
        duplicates: 0,
      });
      expect(await countFor("transactions")).toBe(0);
      expect(await countFor("import_batches")).toBe(0);

      const idem = await adminClient
        .from("mcp_idempotency")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("idempotency_key", key);
      expect(idem.data).toHaveLength(0);
    });

    it("first import inserts 70 rows + batch + reconciles galinhas; re-import inserts 0 / 70 duplicates", async () => {
      const firstKey = `import-caixa-1-${suffix}`;
      const first = await call("import_extrato", {
        idempotency_key: firstKey,
        kind: "caixa",
        csv_base64: caixaBase64,
        filename: "extrato-2026-12.csv",
      });
      expect(first.isError).toBeUndefined();
      const firstPayload = payloadOf(first);
      expect(firstPayload).toMatchObject({
        dryRun: false,
        persisted: true,
        kind: "caixa",
        filename: "extrato-2026-12.csv",
        lines: 70,
        imported: 70,
        duplicates: 0,
        errors: [],
        ambiguousBills: [],
      });
      expect(typeof firstPayload.batchId).toBe("string");
      const reconciled = firstPayload.reconciled as Array<Record<string, unknown>>;
      expect(reconciled).toHaveLength(1);
      expect(reconciled[0]?.id).toBe(BILL_ID);
      const paidTransactionId = reconciled[0]?.paidTransactionId as string;
      expect(typeof paidTransactionId).toBe("string");

      expect(await countFor("transactions")).toBe(70);
      expect(await countFor("import_batches")).toBe(1);
      const batch = await adminClient
        .from("import_batches")
        .select("kind, filename, lines, imported, duplicates, errors")
        .eq("id", firstPayload.batchId as string)
        .single();
      expect(batch.error).toBeNull();
      expect(batch.data).toMatchObject({
        kind: "caixa",
        filename: "extrato-2026-12.csv",
        lines: 70,
        imported: 70,
        duplicates: 0,
        errors: [],
      });

      // §3.14: bill is pago and points at the existing R$ 110 out transaction.
      const bill = await adminClient
        .from("bills")
        .select("status, paid_transaction_id")
        .eq("id", BILL_ID)
        .single();
      expect(bill.error).toBeNull();
      expect(bill.data).toEqual({
        status: "pago",
        paid_transaction_id: paidTransactionId,
      });
      const paidTx = await adminClient
        .from("transactions")
        .select("direction, amount_cents, occurred_on, category_id")
        .eq("id", paidTransactionId)
        .single();
      expect(paidTx.data).toMatchObject({
        direction: "out",
        amount_cents: 11_000,
        occurred_on: "2026-12-18",
      });
      expect(paidTx.data?.category_id).toBeTruthy();

      // Second import of the SAME CSV with a NEW key: 0 imported, 70 duplicates.
      const second = await call("import_extrato", {
        idempotency_key: `import-caixa-2-${suffix}`,
        kind: "caixa",
        csv: caixaCsv,
        filename: "extrato-2026-12.csv",
      });
      expect(second.isError).toBeUndefined();
      const secondPayload = payloadOf(second);
      expect(secondPayload).toMatchObject({
        lines: 70,
        imported: 0,
        duplicates: 70,
        reconciled: [],
        errors: [],
      });
      expect(secondPayload.batchId).not.toBe(firstPayload.batchId);
      expect(await countFor("transactions")).toBe(70);
      expect(await countFor("import_batches")).toBe(2);
    });

    it("imports the alelo fixture (66 rows, all cards known)", async () => {
      const result = await call("import_extrato", {
        idempotency_key: `import-alelo-1-${suffix}`,
        kind: "alelo",
        csv_base64: Buffer.from(aleloCsv, "utf8").toString("base64"),
        filename: "extrato-2026-alelo.csv",
      });
      expect(result.isError).toBeUndefined();
      expect(payloadOf(result)).toMatchObject({
        kind: "alelo",
        lines: 66,
        imported: 66,
        duplicates: 0,
        errors: [],
      });
      expect(await countFor("transactions")).toBe(136);

      const again = await call("import_extrato", {
        idempotency_key: `import-alelo-2-${suffix}`,
        kind: "alelo",
        csv_base64: Buffer.from(aleloCsv, "utf8").toString("base64"),
      });
      expect(payloadOf(again)).toMatchObject({ imported: 0, duplicates: 66 });
      expect(await countFor("transactions")).toBe(136);
    });

    it("compute_payroll returns net 242293 and is audited", async () => {
      const key = `payroll-${suffix}`;
      const result = await call("compute_payroll", {
        idempotency_key: key,
        gross_cents: 950_000,
        vale_cents: 380_000,
        dependents: 2,
        health_cents: 94_000,
        dental_cents: 2_121,
      });
      expect(result.isError).toBeUndefined();
      expect(payloadOf(result)).toMatchObject({
        grossCents: 950_000,
        inssBaseCents: 847_555,
        inssCents: 98_809,
        irrfBaseCents: 813_273,
        irrfCents: 132_777,
        totalDeductionsCents: 707_707,
        netCents: 242_293,
      });
      expect(textOf(result)).toContain("242293");

      // audit_log: one row per call, csv_base64 omitted, no raw CSV anywhere.
      const audit = await adminClient
        .from("audit_log")
        .select("tool, ok, dry_run, idempotency_key, params, result_summary")
        .eq("owner_id", ownerId)
        .order("id", { ascending: true });
      expect(audit.error).toBeNull();
      expect(audit.data).toHaveLength(callCount);

      const importRows = (audit.data ?? []).filter(
        (row) => row.tool === "import_extrato",
      );
      expect(importRows.length).toBeGreaterThanOrEqual(5);
      for (const row of audit.data ?? []) {
        expect(row.ok).toBe(true);
        const params = (row.params ?? {}) as Record<string, unknown>;
        const serialized = JSON.stringify(params);
        expect(serialized).not.toContain("Smart Travel");
        expect(serialized).not.toContain("Jean Carlos");
        expect(serialized).not.toContain(caixaBase64.slice(0, 24));
        if ("csv_base64" in params) expect(params.csv_base64).toBe("[OMITTED]");
        if ("csv" in params) expect(params.csv).toBe("[OMITTED]");
      }
      const dryRow = (audit.data ?? []).find((row) => row.dry_run === true);
      expect(dryRow?.tool).toBe("import_extrato");

      const payrollRow = (audit.data ?? []).find((row) => row.idempotency_key === key);
      expect(payrollRow).toMatchObject({
        tool: "compute_payroll",
        ok: true,
        dry_run: false,
      });
      expect((payrollRow?.result_summary as Record<string, unknown>)?.netCents).toBe(
        242_293,
      );
    });
  },
);
