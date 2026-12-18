import "server-only";

import type { ImportSource } from "@/lib/import/types";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface ImportBatchRow {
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

interface RawImportBatchRow {
  id: string;
  kind: ImportSource;
  filename: string;
  file_sha256: string;
  lines: number;
  imported: number;
  duplicates: number;
  errors: unknown;
  created_at: string;
}

function normalizeErrors(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) =>
    typeof entry === "string" ? entry : JSON.stringify(entry),
  );
}

/** Most recent import batches for the signed-in owner (RLS scoped). */
export async function listImportBatches(limit = 5): Promise<ImportBatchRow[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("import_batches")
    .select(
      "id, kind, filename, file_sha256, lines, imported, duplicates, errors, created_at",
    )
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<RawImportBatchRow[]>();

  if (error) throw new Error(`Falha ao carregar lotes de importação: ${error.message}`);

  return (data ?? []).map((row) => ({
    id: row.id,
    kind: row.kind,
    filename: row.filename,
    fileSha256: row.file_sha256,
    lines: row.lines,
    imported: row.imported,
    duplicates: row.duplicates,
    errors: normalizeErrors(row.errors),
    createdAt: row.created_at,
  }));
}
