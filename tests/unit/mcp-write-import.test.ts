import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { parseExtratoCsv } from "@/lib/domain/csv-import";
import { qualifyDuplicateOccurrences, sha256Hex } from "@/lib/import/csv-source";
import { planBillReconciliation, toReconciledBill } from "@/lib/import/reconcile";
import type { ReconciledBill } from "@/lib/import/types";
import { OMITTED, sanitizeParams, summarizeResult } from "@/lib/mcp/audit";
import { createMemoryIdempotencyStore } from "@/lib/mcp/idempotency";
import {
  clearToolRegistry,
  listToolsForScope,
  registeredToolNames,
  type ToolContext,
  type ToolDefinition,
} from "@/lib/mcp/registry";
import { registerBuiltinTools } from "@/lib/mcp/tools/register";
import {
  buildWriteImportTools,
  type ImportCsvInput,
  type ImportPreviewOutcome,
  type ImportRunOutcome,
  type ImportWriteSource,
} from "@/lib/mcp/tools/write-import";

/**
 * TASK-4.5 — MCP write tools `import_extrato` and `compute_payroll`.
 *
 * The tool bodies are exercised over an in-memory `ImportWriteSource` that
 * uses the SAME pure helpers as `lib/import` (`parseExtratoCsv`,
 * `qualifyDuplicateOccurrences`, `dedupeRows`, `planBillReconciliation`), so
 * the fixture import assertions (1st run → N new, 2nd run → 0 new / N
 * duplicates, galinhas §3.14 reconciled) hold without a database. Against the
 * real Postgres + `runImport` see `tests/integration/mcp-import.test.ts`.
 */

const OWNER = "11111111-1111-4111-8111-111111111111";
const TOKEN = "44444444-4444-4444-8444-444444444444";

const WRITE_CONTEXT: ToolContext = {
  tokenId: TOKEN,
  ownerId: OWNER,
  scope: "write",
};
const READ_CONTEXT: ToolContext = { tokenId: TOKEN, ownerId: OWNER, scope: "read" };

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const FIXTURES = resolve(REPO_ROOT, "tests/fixtures/financeiro");
const caixaCsv = readFileSync(resolve(FIXTURES, "extrato-2026-12.csv"), "utf8");
const caixaBase64 = Buffer.from(caixaCsv, "utf8").toString("base64");
const aleloCsv = readFileSync(resolve(FIXTURES, "extrato-2026-alelo.csv"), "utf8");

interface MemoryBill {
  id: string;
  description: string;
  kind: "pagar" | "receber";
  amountMinCents: number;
  amountMaxCents: number;
  precision: "exact" | "estimate" | "range";
  dueOn: string | null;
  status: string;
  paidTransactionId: string | null;
}

function createMemoryImportSource(seed?: { bills?: MemoryBill[] }) {
  const hashes = new Set<string>();
  const bills = (seed?.bills ?? []).map((bill) => ({ ...bill }));
  const batches: Record<string, unknown>[] = [];
  const calls = { preview: 0, run: 0 };
  const reconciledAll: ReconciledBill[] = [];
  let seq = 0;

  const source: ImportWriteSource & {
    batches: Record<string, unknown>[];
    calls: { preview: number; run: number };
  } = {
    batches,
    calls,

    async preview(
      _ownerId: string,
      input: ImportCsvInput,
    ): Promise<ImportPreviewOutcome> {
      calls.preview += 1;
      try {
        const rows = parseExtratoCsv(input.source, input.csv);
        const qualified = qualifyDuplicateOccurrences(rows);
        let newCount = 0;
        let duplicateCount = 0;
        const seen = new Set(hashes);
        for (const row of qualified) {
          if (seen.has(row.externalHash)) duplicateCount += 1;
          else {
            seen.add(row.externalHash);
            newCount += 1;
          }
        }
        return {
          ok: true,
          preview: {
            source: input.source,
            filename: input.filename,
            fileSha256: sha256Hex(input.csv),
            lines: rows.length,
            newCount,
            duplicateCount,
            sample: [],
          },
        };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async run(_ownerId: string, input: ImportCsvInput): Promise<ImportRunOutcome> {
      calls.run += 1;
      try {
        const rows = parseExtratoCsv(input.source, input.csv);
        const qualified = qualifyDuplicateOccurrences(rows);
        const inserted = qualified.filter((row) => !hashes.has(row.externalHash));
        const duplicates = qualified.length - inserted.length;
        for (const row of inserted) hashes.add(row.externalHash);

        const transactions = qualified
          .filter((row) => hashes.has(row.externalHash))
          .map((row) => ({
            id: `tx-${++seq}`,
            occurredOn: row.occurredOn,
            direction: row.direction,
            amountCents: row.amountCents,
            description: row.description,
            categoryName: row.category,
            transferId: null,
            isRefund: false,
          }));

        const plan = planBillReconciliation(
          bills.map((bill) => ({ ...bill })),
          transactions,
        );
        const reconciled: ReconciledBill[] = [];
        for (const match of plan.matches) {
          const bill = bills.find((candidate) => candidate.id === match.bill.id);
          if (bill) {
            bill.status = "pago";
            bill.paidTransactionId = match.transaction.id;
            const entry = toReconciledBill(match);
            reconciled.push(entry);
            reconciledAll.push(entry);
          }
        }

        const report = {
          batchId: `batch-${batches.length + 1}`,
          kind: input.source,
          filename: input.filename,
          fileSha256: sha256Hex(input.csv),
          lines: rows.length,
          imported: inserted.length,
          duplicates,
          errors: [] as string[],
          reconciled,
          ambiguousBills: plan.ambiguous.map((entry) => entry.billId),
        };
        batches.push(report);
        return { ok: true, report };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
  return source;
}

type MemoryStore = ReturnType<typeof createMemoryIdempotencyStore>;

function makeTools(
  source: ImportWriteSource,
  store: MemoryStore = createMemoryIdempotencyStore(),
) {
  const tools = buildWriteImportTools(source, { store });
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

const GALINHAS_BILL: MemoryBill = {
  id: "galinhas-jean",
  description: "3 galinhas + 1 galo (restante)",
  kind: "pagar",
  amountMinCents: 11_000,
  amountMaxCents: 11_000,
  precision: "exact",
  dueOn: "2026-12-18",
  status: "aberto",
  paidTransactionId: null,
};

// ------------------------------------------------------------- import_extrato

describe("import_extrato", () => {
  it("imports the caixa fixture once (70 new) and twice (0 new / 70 duplicates)", async () => {
    const source = createMemoryImportSource({ bills: [GALINHAS_BILL] });
    const { get } = makeTools(source);
    const tool = get("import_extrato");

    const first = await tool.handler(
      {
        idempotency_key: "import-caixa-1",
        kind: "caixa",
        csv_base64: caixaBase64,
        filename: "extrato-2026-12.csv",
      },
      WRITE_CONTEXT,
    );
    expect(first.isError).toBeUndefined();
    const firstPayload = payloadOf(first);
    expect(firstPayload).toMatchObject({
      dryRun: false,
      persisted: true,
      kind: "caixa",
      filename: "extrato-2026-12.csv",
      fileSha256: sha256Hex(caixaCsv),
      lines: 70,
      imported: 70,
      duplicates: 0,
      ambiguousBills: [],
    });
    expect(firstPayload.errors).toEqual([]);
    expect(firstPayload.batchId).toBe("batch-1");
    // §3.14: galinhas bill reconciled with the existing R$ 110 out row.
    const reconciled = firstPayload.reconciled as Array<Record<string, unknown>>;
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]).toMatchObject({ id: "galinhas-jean" });
    expect(typeof reconciled[0]?.paidTransactionId).toBe("string");
    // Never echoes the CSV or row dump.
    expect(JSON.stringify(firstPayload)).not.toContain("Jean Carlos");
    expect(textOf(first)).not.toContain("Smart Travel");

    const second = await tool.handler(
      {
        idempotency_key: "import-caixa-2",
        kind: "caixa",
        csv: caixaCsv,
        filename: "extrato-2026-12.csv",
      },
      WRITE_CONTEXT,
    );
    expect(second.isError).toBeUndefined();
    const secondPayload = payloadOf(second);
    expect(secondPayload).toMatchObject({
      lines: 70,
      imported: 0,
      duplicates: 70,
      reconciled: [],
      errors: [],
    });
    expect(secondPayload.batchId).toBe("batch-2");
    expect(source.batches).toHaveLength(2);
    expect(source.calls.run).toBe(2);
  });

  it("accepts plain csv text, detects unknown base64 and missing input", async () => {
    const source = createMemoryImportSource();
    const { get } = makeTools(source);
    const tool = get("import_extrato");

    const textRun = await tool.handler(
      { idempotency_key: "import-text-1", kind: "alelo", csv: aleloCsv },
      WRITE_CONTEXT,
    );
    expect(textRun.isError).toBeUndefined();
    expect(payloadOf(textRun)).toMatchObject({
      kind: "alelo",
      imported: 66,
      duplicates: 0,
    });

    const invalid = await tool.handler(
      { idempotency_key: "import-bad-1", kind: "caixa", csv_base64: "%%%não-base64%%%" },
      WRITE_CONTEXT,
    );
    expect(invalid.isError).toBe(true);
    expect(textOf(invalid)).toContain("base64");

    const missing = await tool.handler(
      { idempotency_key: "import-bad-2", kind: "caixa" },
      WRITE_CONTEXT,
    );
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("csv_base64");

    const both = await tool.handler(
      {
        idempotency_key: "import-bad-3",
        kind: "caixa",
        csv: caixaCsv,
        csv_base64: caixaBase64,
      },
      WRITE_CONTEXT,
    );
    expect(both.isError).toBe(true);
    expect(textOf(both)).toContain("não ambos");
  });

  it("dry_run previews counts without persisting or touching the idempotency store", async () => {
    const source = createMemoryImportSource();
    const { store, get } = makeTools(source);

    const preview = await get("import_extrato").handler(
      {
        idempotency_key: "import-dry-1",
        dry_run: true,
        kind: "caixa",
        csv_base64: caixaBase64,
      },
      WRITE_CONTEXT,
    );
    expect(preview.isError).toBeUndefined();
    expect(payloadOf(preview)).toMatchObject({
      dryRun: true,
      persisted: false,
      kind: "caixa",
      lines: 70,
      wouldImport: 70,
      duplicates: 0,
    });
    expect(source.calls.preview).toBe(1);
    expect(source.calls.run).toBe(0);
    expect(source.batches).toHaveLength(0);
    expect(store.rows()).toHaveLength(0);
  });

  it("replays the stored result on retry with the same idempotency_key", async () => {
    const source = createMemoryImportSource();
    const { store, get } = makeTools(source);
    const args = {
      idempotency_key: "import-retry-1",
      kind: "caixa",
      csv_base64: caixaBase64,
    };

    const first = await get("import_extrato").handler(args, WRITE_CONTEXT);
    const retry = await get("import_extrato").handler(args, WRITE_CONTEXT);
    expect(retry).toEqual(first);
    expect(source.calls.run).toBe(1);
    expect(source.batches).toHaveLength(1);
    expect(store.rows()).toHaveLength(1);
  });

  it("refuses a read token with 403 before any parsing/writing", async () => {
    const source = createMemoryImportSource();
    const { get } = makeTools(source);
    const result = await get("import_extrato").handler(
      { idempotency_key: "import-read-1", kind: "caixa", csv_base64: caixaBase64 },
      READ_CONTEXT,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("403");
    expect(source.calls.run).toBe(0);
    expect(source.calls.preview).toBe(0);
  });

  it("keeps raw CSV out of audit params and keeps the result summary compact", () => {
    const params = sanitizeParams({
      idempotency_key: "import-audit-1",
      kind: "caixa",
      csv_base64: caixaBase64,
      csv: caixaCsv,
      csv_text: caixaCsv,
      filename: "extrato-2026-12.csv",
    });
    expect(params.csv_base64).toBe(OMITTED);
    expect(params.csv).toBe(OMITTED);
    expect(params.csv_text).toBe(OMITTED);
    expect(params.kind).toBe("caixa");
    expect(params.filename).toBe("extrato-2026-12.csv");
    expect(JSON.stringify(params)).not.toContain("Smart Travel");
    expect(JSON.stringify(params)).not.toContain(caixaBase64.slice(0, 24));

    const summary = summarizeResult({
      dryRun: false,
      batchId: "batch-1",
      kind: "caixa",
      lines: 70,
      imported: 70,
      duplicates: 0,
      errors: [],
      reconciled: [
        { id: "galinhas-jean", description: "3 galinhas", paidTransactionId: "tx-1" },
      ],
      ambiguousBills: [],
    });
    expect(JSON.stringify(summary).length).toBeLessThanOrEqual(1500);
    expect(JSON.stringify(summary)).not.toContain("export function");
  });
});

// ------------------------------------------------------------ compute_payroll

describe("compute_payroll", () => {
  const PAYSLIP = {
    gross_cents: 950_000,
    vale_cents: 380_000,
    dependents: 2,
    health_cents: 94_000,
    dental_cents: 2_121,
  };

  it("returns the 31/12 payslip breakdown with net 242293", async () => {
    const source = createMemoryImportSource();
    const { get } = makeTools(source);
    const result = await get("compute_payroll").handler(
      { idempotency_key: "payroll-1", ...PAYSLIP },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload).toMatchObject({
      dryRun: false,
      persisted: false,
      grossCents: 950_000,
      valeCents: 380_000,
      dependents: 2,
      healthCents: 94_000,
      dentalCents: 2_121,
      inssBaseCents: 847_555,
      inssCents: 98_809,
      irrfMode: "dependent",
      irrfBaseDeductionCents: 37_918,
      irrfBaseCents: 813_273,
      irrfRateBps: 2_750,
      irrfBracketDeductionCents: 90_873,
      irrfCents: 132_777,
      totalDeductionsCents: 707_707,
      netCents: 242_293,
    });
    expect(payload.inssBrackets).toHaveLength(4);
    expect(source.calls.run).toBe(0);
    expect(source.calls.preview).toBe(0);
    expect(textOf(result)).toContain("242293");
  });

  it("applies defaults (vale/dependents/health/dental = 0) and dry_run is computed the same", async () => {
    const source = createMemoryImportSource();
    const { store, get } = makeTools(source);
    const result = await get("compute_payroll").handler(
      { idempotency_key: "payroll-dry-1", dry_run: true, gross_cents: 500_000 },
      WRITE_CONTEXT,
    );
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload).toMatchObject({
      dryRun: true,
      grossCents: 500_000,
      valeCents: 0,
      dependents: 0,
      healthCents: 0,
      dentalCents: 0,
      netCents: (payload as { netCents: number }).netCents,
    });
    expect(typeof payload.netCents).toBe("number");
    expect(store.rows()).toHaveLength(0);
  });

  it("rejects a read token (403) and invalid input", async () => {
    const source = createMemoryImportSource();
    const { get } = makeTools(source);
    const forbidden = await get("compute_payroll").handler(
      { idempotency_key: "payroll-read-1", ...PAYSLIP },
      READ_CONTEXT,
    );
    expect(forbidden.isError).toBe(true);
    expect(textOf(forbidden)).toContain("403");

    const negative = await get("compute_payroll").handler(
      { idempotency_key: "payroll-bad-1", gross_cents: -1 },
      WRITE_CONTEXT,
    );
    expect(negative.isError).toBe(true);
    expect(textOf(negative)).toContain("gross_cents");

    const missingKey = await get("compute_payroll").handler(
      { ...PAYSLIP },
      WRITE_CONTEXT,
    );
    expect(missingKey.isError).toBe(true);
    expect(textOf(missingKey)).toContain("idempotency_key");
  });
});

// ---------------------------------------------------------------- registration

describe("registry — write tools TASK-4.5", () => {
  it("registers import_extrato and compute_payroll under scope write only", () => {
    clearToolRegistry();
    registerBuiltinTools();
    try {
      const names = registeredToolNames();
      const writeNames = listToolsForScope("write").map((tool) => tool.name);
      const readNames = listToolsForScope("read").map((tool) => tool.name);
      for (const name of ["import_extrato", "compute_payroll"]) {
        expect(names).toContain(name);
        expect(writeNames).toContain(name);
        expect(readNames).not.toContain(name);
      }
    } finally {
      clearToolRegistry();
    }
  });
});
