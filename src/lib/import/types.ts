/**
 * Shared, framework-free types for the CSV import flow (`/importar`).
 *
 * Kept separate from `csv-import.ts` so the client components can type their
 * action state without pulling `node:crypto` or the domain parser into the
 * browser bundle.
 */

export type ImportSource = "caixa" | "alelo";

export type PreviewStatus = "nova" | "duplicada";

export interface PreviewRow {
  /** 1-based data row index (header excluded), same as `ExtratoRow.sourceRow`. */
  sourceRow: number;
  occurredOn: string;
  description: string;
  direction: "in" | "out";
  amountCents: number;
  category: string;
  status: PreviewStatus;
}

export interface ImportPreview {
  source: ImportSource;
  filename: string;
  fileSha256: string;
  /** Data rows parsed from the CSV (header excluded). */
  lines: number;
  /** Rows that would be inserted (external_hash not present in the ledger). */
  newCount: number;
  /** Rows already present in the ledger (same external_hash). */
  duplicateCount: number;
  /** First rows in source order, each marked nova/duplicada. */
  sample: PreviewRow[];
}

export interface ReconciledBill {
  id: string;
  description: string;
  paidTransactionId: string;
}

export interface ImportRunReport {
  batchId: string | null;
  kind: ImportSource;
  filename: string;
  fileSha256: string;
  lines: number;
  imported: number;
  duplicates: number;
  errors: string[];
  reconciled: ReconciledBill[];
  ambiguousBills: string[];
}
