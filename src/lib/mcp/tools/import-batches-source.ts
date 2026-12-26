/**
 * Supabase-backed `ImportBatchSource` for `list_import_batches`
 * (MIMONEY-MCP-04). Server-only: service_role client, query explicitly
 * scoped by `owner_id` (the token's owner) because service_role bypasses RLS.
 */

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ImportSource } from "@/lib/import/types";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type { ImportBatch, ImportBatchSource } from "./import-batches";

interface ImportBatchRow {
  id: string;
  kind: ImportSource;
  filename: string;
  file_sha256: string;
  lines: number | string;
  imported: number | string;
  duplicates: number | string;
  errors: unknown;
  created_at: string;
}

const BATCH_COLUMNS =
  "id, kind, filename, file_sha256, lines, imported, duplicates, errors, created_at";

function toInt(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function toErrors(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry));
  if (typeof value === "string" && value.length > 0) return [value];
  return [];
}

function mapBatch(row: ImportBatchRow): ImportBatch {
  return {
    id: row.id,
    kind: row.kind,
    filename: row.filename,
    fileSha256: row.file_sha256,
    lines: toInt(row.lines),
    imported: toInt(row.imported),
    duplicates: toInt(row.duplicates),
    errors: toErrors(row.errors),
    createdAt: row.created_at,
  };
}

export function createSupabaseImportBatchSource(
  client: SupabaseClient = supabaseAdmin,
): ImportBatchSource {
  return {
    async listImportBatches(ownerId) {
      const { data, error } = await client
        .from("import_batches")
        .select(BATCH_COLUMNS)
        .eq("owner_id", ownerId)
        .order("created_at", { ascending: false });
      if (error) {
        throw new Error(
          `import_batches: ${error.message}${error.code ? ` (${error.code})` : ""}`,
        );
      }
      return ((data ?? []) as ImportBatchRow[]).map(mapBatch);
    },
  };
}
