import { createHash } from "node:crypto";
import { parseCsvRows } from "../domain/bills";
import {
  dedupeRows,
  type ExtratoRow,
  type ImportSource,
  parseExtratoCsv,
} from "../domain/csv-import";
import type { ImportPreview, PreviewRow } from "./types";

/**
 * Pure helpers shared by the `/importar` preview, the confirm Server Action
 * and the unit tests.
 *
 * `qualifyDuplicateOccurrences` mirrors the rule used by
 * `scripts/import-fixtures.ts` (which is not modified by this task): the
 * fixtures contain 3 pairs of lines identical in every hashed field, which are
 * distinct transactions but collide on `transactions.external_hash UNIQUE`.
 * The first occurrence keeps the canonical hash; the n-th occurrence gets
 * sha256(`<canonical>#<n>`) — deterministic across re-imports, so a second
 * run still maps every line to an existing hash and reports 100% duplicates.
 */

export const DEFAULT_SAMPLE_LIMIT = 10;

const MAX_FILENAME_LENGTH = 200;

/** Canonical, non-empty filename (falls back to `extrato-<source>.csv`). */
export function normalizeFilename(filename: string, source: ImportSource): string {
  const cleaned = filename.replace(/[\r\n\t]+/g, " ").trim();
  if (cleaned.length === 0) return `extrato-${source}.csv`;
  return cleaned.slice(0, MAX_FILENAME_LENGTH);
}

/**
 * Detects the statement kind from the CSV header: the Alelo statement has a
 * `cartao` column; the Caixa statement has `estabelecimento`/`tipo`/`valor`
 * and no `cartao`. Returns `null` when the header is unrecognizable.
 */
export function detectImportSource(csv: string): ImportSource | null {
  let header: string[] | undefined;
  try {
    header = parseCsvRows(csv)[0];
  } catch {
    return null;
  }
  if (!header) return null;
  const columns = new Set(
    header.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0),
  );
  if (columns.has("cartao")) return "alelo";
  if (columns.has("estabelecimento") && columns.has("tipo") && columns.has("valor")) {
    return "caixa";
  }
  return null;
}

/** Deterministic unique hashes for identical lines inside the same file. */
export function qualifyDuplicateOccurrences(rows: readonly ExtratoRow[]): ExtratoRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const occurrence = (seen.get(row.externalHash) ?? 0) + 1;
    seen.set(row.externalHash, occurrence);
    if (occurrence === 1) return row;
    const qualified = createHash("sha256")
      .update(`${row.externalHash}#${occurrence}`)
      .digest("hex");
    return { ...row, externalHash: qualified };
  });
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface PreviewInput {
  source: ImportSource;
  csv: string;
  filename: string;
  existingHashes: Iterable<string>;
  sampleLimit?: number;
}

export type ImportPreviewResult =
  | { ok: true; preview: ImportPreview }
  | { ok: false; message: string };

/**
 * Parses the CSV with `lib/domain/csv-import`, qualifies same-file duplicate
 * lines, splits rows into new vs already-in-ledger (by `external_hash`) and
 * returns a small serializable preview for the UI.
 */
export function buildImportPreview(input: PreviewInput): ImportPreviewResult {
  const { source, csv, existingHashes } = input;

  let rows: ExtratoRow[];
  try {
    rows = parseExtratoCsv(source, csv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message };
  }

  const qualified = qualifyDuplicateOccurrences(rows);
  const { inserted, duplicates } = dedupeRows(qualified, existingHashes);
  const insertedHashes = new Set(inserted.map((row) => row.externalHash));
  const limit = input.sampleLimit ?? DEFAULT_SAMPLE_LIMIT;
  const sample: PreviewRow[] = qualified.slice(0, limit).map((row) => ({
    sourceRow: row.sourceRow,
    occurredOn: row.occurredOn,
    description: row.description,
    direction: row.direction,
    amountCents: row.amountCents,
    category: row.category,
    status: insertedHashes.has(row.externalHash) ? "nova" : "duplicada",
  }));

  return {
    ok: true,
    preview: {
      source,
      filename: normalizeFilename(input.filename, source),
      fileSha256: sha256Hex(csv),
      lines: rows.length,
      newCount: inserted.length,
      duplicateCount: duplicates.length,
      sample,
    },
  };
}
