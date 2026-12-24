/**
 * MCP read tool `list_import_batches` (MIMONEY-MCP-04).
 *
 * Lists the owner's `import_batches` rows (one per `import_extrato` run) with
 * import counts and the recorded reconciliation status. `import_batches.errors`
 * is a jsonb string array that holds BOTH import failures and reconciliation
 * failures (the latter prefixed with "conciliação" by
 * `lib/import/server.ts`), so the tool splits them:
 *   - `reconciliationStatus`: "error" when any reconciliation error was
 *     recorded, "ok" otherwise;
 *   - `reconciliationErrors` / `importErrors`: the two slices of `errors`.
 *
 * Scope `read`, owner-scoped through `ImportBatchSource` (service_role bypasses
 * RLS, so the source always filters by `owner_id`).
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ImportSource } from "@/lib/import/types";
import type { ToolDefinition, ToolInputSchema } from "../registry";

// -------------------------------------------------------------------- source

/** One `import_batches` row (camelCase). */
export interface ImportBatch {
  id: string;
  kind: ImportSource;
  filename: string;
  fileSha256: string;
  lines: number;
  imported: number;
  duplicates: number;
  errors: string[];
  createdAt: string;
}

export interface ImportBatchSource {
  /** All import batches of the owner (newest first is done by the tool). */
  listImportBatches(ownerId: string): Promise<ImportBatch[]>;
}

// ------------------------------------------------------------------- helpers

const RECONCILIATION_PREFIX = "conciliação";
const DEFAULT_BATCH_LIMIT = 50;

function ok(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(raiz)"}: ${issue.message}`)
    .join("; ");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toInputSchema(schema: z.ZodType): ToolInputSchema {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return json as unknown as ToolInputSchema;
}

function batchView(batch: ImportBatch): Record<string, unknown> {
  const reconciliationErrors = batch.errors.filter((entry) =>
    entry.startsWith(RECONCILIATION_PREFIX),
  );
  const importErrors = batch.errors.filter(
    (entry) => !entry.startsWith(RECONCILIATION_PREFIX),
  );
  return {
    id: batch.id,
    kind: batch.kind,
    filename: batch.filename,
    fileSha256: batch.fileSha256,
    lines: batch.lines,
    imported: batch.imported,
    duplicates: batch.duplicates,
    errorsCount: batch.errors.length,
    errors: batch.errors,
    reconciliationStatus: reconciliationErrors.length > 0 ? "error" : "ok",
    reconciliationErrors,
    importErrors,
    createdAt: batch.createdAt,
  };
}

// --------------------------------------------------------------------- input

const ListImportBatchesInput = z
  .object({
    kind: z
      .enum(["caixa", "alelo"])
      .optional()
      .describe("Filtra por origem do extrato: 'caixa' ou 'alelo'."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe("Máximo de lotes retornados (padrão 50, máximo 200)."),
  })
  .strict();

// -------------------------------------------------------------------- factory

/** Builds the `list_import_batches` read tool (scope `read`). */
export function buildImportBatchTools(source: ImportBatchSource): ToolDefinition[] {
  const listImportBatches: ToolDefinition = {
    name: "list_import_batches",
    title: "Lotes de importação",
    description:
      "Lista os lotes de importação do dono (tabela import_batches, um por execução de import_extrato), mais recentes primeiro, com filename, fileSha256, lines, imported, duplicates, errors e o status de conciliação (reconciliationStatus 'ok'|'error' + reconciliationErrors, separando erros de importação em importErrors). Filtros opcionais: kind ('caixa'|'alelo') e limit (padrão 50, máx 200). Retorna count, totalCount (após filtros) e hasMore.",
    scope: "read",
    inputSchema: toInputSchema(ListImportBatchesInput),
    handler: async (input, context) => {
      const parsed = ListImportBatchesInput.safeParse(input);
      if (!parsed.success) {
        return fail(
          `Parâmetros inválidos para list_import_batches: ${describeIssues(parsed.error)}`,
        );
      }
      const { kind, limit: rawLimit } = parsed.data;
      const limit = rawLimit ?? DEFAULT_BATCH_LIMIT;
      try {
        const all = await source.listImportBatches(context.ownerId);
        const filtered = all
          .filter((batch) => (kind ? batch.kind === kind : true))
          .sort((a, b) => {
            if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
            return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
          });
        const page = filtered.slice(0, limit);
        return ok({
          count: page.length,
          totalCount: filtered.length,
          hasMore: filtered.length > page.length,
          limit,
          batches: page.map(batchView),
        });
      } catch (error) {
        return fail(`list_import_batches falhou: ${errorMessage(error)}`);
      }
    },
  };

  return [listImportBatches];
}
