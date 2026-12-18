/**
 * MCP write tools for CSV import and payroll (TASK-4.5 — plan §6.1 / §8).
 *
 * Two write tools built on `buildWriteTool` (TASK-4.1), so every call gets the
 * scope check, mandatory `idempotency_key`, optional `dry_run` and the audit
 * dispatcher wrapper for free:
 *
 *   - import_extrato   decodes `csv_base64` (or plain `csv`), hands it to the
 *                      shared `lib/import` service (`parseExtratoCsv` +
 *                      `qualifyDuplicateOccurrences` + `dedupeRows` on
 *                      `external_hash`, inserts only new rows, records
 *                      `import_batches`, reconciles §3.14 galinhas) and
 *                      returns a compact report — never the CSV or row dump.
 *                      `dry_run` calls the same parse/dedupe preview without
 *                      writing anything (0 rows, 0 batches, no idempotency
 *                      claim);
 *   - compute_payroll  pure domain call (`computePayroll` from
 *                      `lib/domain/payroll`): INSS, IRRF, discounts and net
 *                      (R$ 2.422,93 on the 31/12 payslip). Nothing is
 *                      persisted; it is classified as write per plan §6.1.
 *
 * Persistence is injected through `ImportWriteSource` (Supabase service_role
 * in production via `write-import-source.ts`; in-memory in unit tests). No
 * import rule is re-implemented here: the source delegates to
 * `previewImportCsv` / `runImport` from `lib/import/server`.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { IMPORT_SOURCES, type ImportSource } from "@/lib/domain/csv-import";
import { computePayroll } from "@/lib/domain/payroll";
import type { ImportPreview, ImportRunReport } from "@/lib/import/types";
import type { IdempotencyStore } from "../idempotency";
import type { ToolDefinition } from "../registry";
import { buildWriteTool, type WriteBodyContext } from "../write";

// -------------------------------------------------------------------- source

export interface ImportCsvInput {
  source: ImportSource;
  csv: string;
  filename: string;
}

export type ImportPreviewOutcome =
  | { ok: true; preview: ImportPreview }
  | { ok: false; message: string };

export type ImportRunOutcome =
  | { ok: true; report: ImportRunReport }
  | { ok: false; message: string };

export interface ImportWriteSource {
  /** Parse + dedupe against the ledger without writing (dry_run). */
  preview(ownerId: string, input: ImportCsvInput): Promise<ImportPreviewOutcome>;
  /** Parse → dedupe → insert new rows → import_batches → §3.14 reconcile. */
  run(ownerId: string, input: ImportCsvInput): Promise<ImportRunOutcome>;
}

export interface WriteImportToolOptions {
  /** Injected idempotency store (tests). Production uses the Supabase sink. */
  store?: IdempotencyStore;
}

// ------------------------------------------------------------------- helpers

function ok(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const BASE64_DATA_URL_RE = /^data:[^,]*;base64,/i;
const BASE64_BODY_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Decodes `csv_base64` (tolerates whitespace and `data:...;base64,`). */
function decodeCsvBase64(
  value: string,
): { ok: true; csv: string } | { ok: false; message: string } {
  const body = value.trim().replace(BASE64_DATA_URL_RE, "");
  const compact = body.replace(/\s+/g, "");
  if (compact.length === 0) {
    return { ok: false, message: "csv_base64 está vazio." };
  }
  if (compact.length % 4 === 1 || !BASE64_BODY_RE.test(compact)) {
    return { ok: false, message: "csv_base64 não é um base64 válido." };
  }
  const padded = compact.padEnd(compact.length + ((4 - (compact.length % 4)) % 4), "=");
  let csv: string;
  try {
    csv = Buffer.from(padded, "base64").toString("utf8");
  } catch {
    return { ok: false, message: "csv_base64 não pôde ser decodificado." };
  }
  if (csv.trim().length === 0) {
    return { ok: false, message: "csv_base64 decodificado está vazio." };
  }
  return { ok: true, csv };
}

function resolveCsv(args: {
  csv_base64?: string | undefined;
  csv?: string | undefined;
}): { ok: true; csv: string } | { ok: false; message: string } {
  const hasBase64 = typeof args.csv_base64 === "string" && args.csv_base64.trim() !== "";
  const hasText = typeof args.csv === "string" && args.csv.trim() !== "";
  if (hasBase64 && hasText) {
    return { ok: false, message: "Informe csv_base64 ou csv (texto), não ambos." };
  }
  if (!hasBase64 && !hasText) {
    return { ok: false, message: "Informe csv_base64 ou csv (texto) com o extrato." };
  }
  if (hasBase64) return decodeCsvBase64(args.csv_base64 as string);
  return { ok: true, csv: args.csv as string };
}

// ------------------------------------------------------------- import_extrato

const ImportExtratoInput = z
  .object({
    kind: z
      .enum(IMPORT_SOURCES)
      .describe("Tipo do extrato: 'caixa' (conta corrente) ou 'alelo' (cartões)."),
    csv_base64: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Conteúdo do CSV em base64 (alternativa a csv). Nunca aparece cru no audit_log.",
      ),
    csv: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Conteúdo do CSV em texto puro (alternativa a csv_base64). Também omitido do audit_log.",
      ),
    filename: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Nome do arquivo exibido no relatório (padrão: extrato-<kind>.csv)."),
  })
  .strict();

function buildImportExtratoTool(
  source: ImportWriteSource,
  options: WriteImportToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "import_extrato",
    title: "Importar extrato CSV",
    description:
      "Importa um extrato CSV (kind caixa|alelo; csv_base64 ou csv texto) via lib/import: decodifica, parseia com o domínio, deduplica por external_hash contra o banco, insere apenas as linhas novas, registra o lote em import_batches e concilia contas §3.14 (galinhas). Devolve relatório resumido (linhas/importadas/duplicadas/erros/conciliadas) sem o CSV. Exige scope write, idempotency_key e aceita dry_run (prévia sem gravar nada).",
    schema: ImportExtratoInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const resolved = resolveCsv(args);
      if (!resolved.ok) return fail(`import_extrato inválido: ${resolved.message}`);

      const input: ImportCsvInput = {
        source: args.kind,
        csv: resolved.csv,
        filename: args.filename ?? `extrato-${args.kind}.csv`,
      };

      if (context.dryRun) {
        let preview: ImportPreviewOutcome;
        try {
          preview = await source.preview(context.ownerId, input);
        } catch (error) {
          return fail(`import_extrato falhou: ${errorMessage(error)}`);
        }
        if (!preview.ok) return fail(`import_extrato falhou: ${preview.message}`);
        const p = preview.preview;
        return ok({
          dryRun: true,
          persisted: false,
          kind: p.source,
          filename: p.filename,
          fileSha256: p.fileSha256,
          lines: p.lines,
          wouldImport: p.newCount,
          duplicates: p.duplicateCount,
        });
      }

      let outcome: ImportRunOutcome;
      try {
        outcome = await source.run(context.ownerId, input);
      } catch (error) {
        return fail(`import_extrato falhou: ${errorMessage(error)}`);
      }
      if (!outcome.ok) return fail(`import_extrato falhou: ${outcome.message}`);
      const r = outcome.report;
      return ok({
        dryRun: false,
        persisted: true,
        batchId: r.batchId,
        kind: r.kind,
        filename: r.filename,
        fileSha256: r.fileSha256,
        lines: r.lines,
        imported: r.imported,
        duplicates: r.duplicates,
        errors: r.errors,
        reconciled: r.reconciled,
        ambiguousBills: r.ambiguousBills,
      });
    },
  });
}

// ------------------------------------------------------------ compute_payroll

const ComputePayrollInput = z
  .object({
    gross_cents: z
      .number()
      .int()
      .min(0)
      .describe("Salário bruto mensal em centavos (inteiro >= 0)."),
    vale_cents: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Vale/adiantamento já pago, em centavos (padrão 0)."),
    dependents: z
      .number()
      .int()
      .min(0)
      .max(20)
      .optional()
      .describe("Número de dependentes para o IRRF (0..20, padrão 0)."),
    health_cents: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Desconto pós-imposto de saúde, em centavos (padrão 0)."),
    dental_cents: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Desconto pós-imposto odontológico, em centavos (padrão 0)."),
    other_deductions_cents: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Outros descontos pós-imposto, em centavos (padrão 0)."),
    irrf_mode: z
      .enum(["dependent", "simplified", "auto"])
      .optional()
      .describe(
        "Modo de dedução do IRRF: 'dependent' (dependentes, padrão), 'simplified' (R$ 607,20) ou 'auto' (menor imposto).",
      ),
  })
  .strict();

function buildComputePayrollTool(options: WriteImportToolOptions): ToolDefinition {
  return buildWriteTool({
    name: "compute_payroll",
    title: "Calcular salário líquido",
    description:
      "Calcula o salário líquido mensal de forma pura com lib/domain/payroll (tabelas INSS/IRRF 2026): bruto, vale, dependentes, saúde, dental e outros descontos → base INSS, INSS progressivo por faixa, base e IRRF, descontos totais e líquido em centavos (holerite 31/12 = 242293). Não persiste nada. Exige scope write e idempotency_key; dry_run é irrelevante.",
    schema: ComputePayrollInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      let result: ReturnType<typeof computePayroll>;
      try {
        result = computePayroll({
          grossCents: args.gross_cents,
          valeCents: args.vale_cents ?? 0,
          dependents: args.dependents ?? 0,
          healthCents: args.health_cents ?? 0,
          dentalCents: args.dental_cents ?? 0,
          otherDeductionsCents: args.other_deductions_cents ?? 0,
          ...(args.irrf_mode ? { irrfMode: args.irrf_mode } : {}),
        });
      } catch (error) {
        return fail(`compute_payroll inválido: ${errorMessage(error)}`);
      }
      return ok({
        dryRun: context.dryRun,
        persisted: false,
        grossCents: result.grossCents,
        valeCents: result.valeCents,
        dependents: result.dependents,
        healthCents: result.healthCents,
        dentalCents: result.dentalCents,
        otherDeductionsCents: result.otherDeductionsCents,
        inssBaseCents: result.inssBaseCents,
        inssCents: result.inssCents,
        inssBrackets: [...result.inssBrackets],
        irrfMode: result.irrfMode,
        irrfBaseDeductionCents: result.irrfBaseDeductionCents,
        irrfBaseCents: result.irrfBaseCents,
        irrfRateBps: result.irrfRateBps,
        irrfBracketDeductionCents: result.irrfBracketDeductionCents,
        irrfCents: result.irrfCents,
        totalDeductionsCents: result.totalDeductionsCents,
        netCents: result.netCents,
      });
    },
  });
}

// ----------------------------------------------------------------- tool builder

export function buildWriteImportTools(
  source: ImportWriteSource,
  options: WriteImportToolOptions = {},
): ToolDefinition[] {
  return [buildImportExtratoTool(source, options), buildComputePayrollTool(options)];
}
