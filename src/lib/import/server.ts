import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  dedupeRows,
  type ExtratoRow,
  type ImportSource,
  parseExtratoCsv,
} from "../domain/csv-import";
import {
  buildImportPreview,
  type ImportPreviewResult,
  normalizeFilename,
  qualifyDuplicateOccurrences,
  sha256Hex,
} from "./csv-source";
import {
  planBillReconciliation,
  type ReconcileBill,
  type ReconcileTransaction,
  toReconciledBill,
} from "./reconcile";
import type { ImportRunReport, ReconciledBill } from "./types";

/**
 * Server-side import service for `/importar` (plan §3.13 / §3.14).
 *
 * Reuses `lib/domain/csv-import` for parsing/hashing/dedupe and mirrors the
 * fixture script's persistence rules:
 *   - new categories seen in the CSV are created (owner/direction scoped);
 *   - Caixa rows go to the `cash` account (prefers `Caixa`), Alelo rows to the
 *     account whose `card_mask` equals the row's `cartao`; unknown cards are
 *     reported as row errors instead of failing the whole file;
 *   - transactions keep their `external_hash` (unique), `source = csv_import`
 *     and `is_refund` per the §3.13 estorno criterion;
 *   - one `import_batches` row records filename, sha256, lines, imported,
 *     duplicates and errors for every run (including 0-new re-imports);
 *   - §3.14: open `pagar` bills with an equivalent existing `out` transaction
 *     (galinhas 110 on 18/12) are marked `pago` and linked through
 *     `paid_transaction_id` — never creating a second transaction.
 */

type Db = SupabaseClient;

interface OwnerAccountRow {
  id: string;
  name: string;
  kind: string;
  card_mask: string | null;
}

interface OwnerCategoryRow {
  id: string;
  name: string;
  direction: "in" | "out";
}

interface RawBillRow {
  id: string;
  description: string;
  kind: "pagar" | "receber";
  amount_min_cents: number | string;
  amount_max_cents: number | string;
  precision: "exact" | "estimate" | "range";
  due_on: string | null;
  status: string;
  paid_transaction_id: string | null;
}

interface RawLedgerTxRow {
  id: string;
  occurred_on: string;
  direction: "in" | "out";
  amount_cents: number | string;
  description: string;
  category_id: string | null;
  transfer_id: string | null;
  is_refund: boolean;
}

export interface ImportInput {
  ownerId: string;
  source: ImportSource;
  csv: string;
  filename: string;
}

export type ImportRunResult =
  | { ok: true; report: ImportRunReport }
  | { ok: false; message: string };

export interface PreviewServerInput extends ImportInput {
  sampleLimit?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function categoryKey(direction: "in" | "out", name: string): string {
  return `${direction}:${name}`;
}

/** §3.13 refund criterion, same as `scripts/import-fixtures.ts`. */
function isRefundRow(row: ExtratoRow): boolean {
  if (row.direction !== "in") return false;
  return (
    row.category === "estorno" ||
    /estorno/i.test(row.detail ?? "") ||
    row.description.toLocaleLowerCase("pt-BR").startsWith("devolucao")
  );
}

/** All `external_hash` values already persisted for this owner. */
export async function fetchExternalHashes(db: Db, ownerId: string): Promise<Set<string>> {
  const hashes = new Set<string>();
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db
      .from("transactions")
      .select("external_hash")
      .eq("owner_id", ownerId)
      .not("external_hash", "is", null)
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(`transactions hashes: ${error.message}`);
    const page = (data ?? []) as { external_hash: string | null }[];
    for (const row of page) {
      if (row.external_hash) hashes.add(row.external_hash);
    }
    if (page.length < pageSize) break;
  }
  return hashes;
}

/** Parses + dedupes against the DB without writing anything. */
export async function previewImportCsv(
  db: Db,
  input: PreviewServerInput,
): Promise<ImportPreviewResult> {
  const existingHashes = await fetchExternalHashes(db, input.ownerId);
  return buildImportPreview({
    source: input.source,
    csv: input.csv,
    filename: input.filename,
    existingHashes,
    sampleLimit: input.sampleLimit,
  });
}

async function fetchAccounts(db: Db, ownerId: string): Promise<OwnerAccountRow[]> {
  const { data, error } = await db
    .from("accounts")
    .select("id, name, kind, card_mask")
    .eq("owner_id", ownerId);
  if (error) throw new Error(`accounts select: ${error.message}`);
  return (data ?? []) as OwnerAccountRow[];
}

function resolveAccountId(
  accounts: readonly OwnerAccountRow[],
  source: ImportSource,
  row: ExtratoRow,
): string | null {
  if (source === "caixa") {
    const caixa =
      accounts.find((account) => account.kind === "cash" && account.name === "Caixa") ??
      accounts.find((account) => account.kind === "cash");
    return caixa?.id ?? null;
  }
  const card = row.card ?? "";
  return accounts.find((account) => account.card_mask === card)?.id ?? null;
}

async function ensureCategories(
  db: Db,
  ownerId: string,
  rows: readonly ExtratoRow[],
): Promise<Map<string, string>> {
  async function selectAll(): Promise<Map<string, string>> {
    const { data, error } = await db
      .from("categories")
      .select("id, name, direction")
      .eq("owner_id", ownerId);
    if (error) throw new Error(`categories select: ${error.message}`);
    const map = new Map<string, string>();
    for (const row of (data ?? []) as OwnerCategoryRow[]) {
      map.set(categoryKey(row.direction, row.name), row.id);
    }
    return map;
  }

  let map = await selectAll();
  const missing = new Map<string, { name: string; direction: "in" | "out" }>();
  for (const row of rows) {
    const key = categoryKey(row.direction, row.category);
    if (!map.has(key) && !missing.has(key)) {
      missing.set(key, { name: row.category, direction: row.direction });
    }
  }
  if (missing.size > 0) {
    const payload = [...missing.values()].map((spec) => ({
      owner_id: ownerId,
      name: spec.name,
      direction: spec.direction,
    }));
    const { error } = await db.from("categories").upsert(payload, {
      onConflict: "owner_id,name,direction",
      ignoreDuplicates: true,
    });
    if (error) throw new Error(`categories upsert: ${error.message}`);
    map = await selectAll();
  }
  return map;
}

async function insertTransactions(
  db: Db,
  rows: Record<string, unknown>[],
  errors: string[],
): Promise<number> {
  const chunkSize = 100;
  let imported = 0;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const { error } = await db.from("transactions").insert(chunk);
    if (!error) {
      imported += chunk.length;
      continue;
    }
    // Isolate the offending row(s) so the good ones still land.
    for (const row of chunk) {
      const { error: rowError } = await db.from("transactions").insert(row);
      if (rowError) {
        const hash = String(row.external_hash ?? "");
        errors.push(
          `insert (${hash.slice(0, 12)}…): ${rowError.code ?? "erro"} ${rowError.message}`,
        );
      } else {
        imported += 1;
      }
    }
  }
  return imported;
}

async function reconcileBills(
  db: Db,
  ownerId: string,
  categories: Map<string, string>,
): Promise<{ reconciled: ReconciledBill[]; ambiguous: string[]; errors: string[] }> {
  const errors: string[] = [];

  const { data: billData, error: billError } = await db
    .from("bills")
    .select(
      "id, description, kind, amount_min_cents, amount_max_cents, precision, due_on, status, paid_transaction_id",
    )
    .eq("owner_id", ownerId)
    .eq("kind", "pagar")
    .eq("status", "aberto");
  if (billError) throw new Error(`bills select: ${billError.message}`);

  const bills: ReconcileBill[] = ((billData ?? []) as RawBillRow[]).map((bill) => ({
    id: bill.id,
    description: bill.description,
    kind: bill.kind,
    amountMinCents: toCents(bill.amount_min_cents),
    amountMaxCents: toCents(bill.amount_max_cents),
    precision: bill.precision,
    dueOn: bill.due_on,
    status: bill.status,
    paidTransactionId: bill.paid_transaction_id,
  }));
  if (bills.length === 0) return { reconciled: [], ambiguous: [], errors };

  const nameById = new Map<string, string>();
  for (const [key, id] of categories) {
    nameById.set(id, key.slice(key.indexOf(":") + 1));
  }

  const transactions: ReconcileTransaction[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db
      .from("transactions")
      .select(
        "id, occurred_on, direction, amount_cents, description, category_id, transfer_id, is_refund",
      )
      .eq("owner_id", ownerId)
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(`transactions select: ${error.message}`);
    const page = (data ?? []) as RawLedgerTxRow[];
    for (const tx of page) {
      transactions.push({
        id: tx.id,
        occurredOn: tx.occurred_on,
        direction: tx.direction,
        amountCents: toCents(tx.amount_cents),
        description: tx.description,
        categoryName: tx.category_id ? (nameById.get(tx.category_id) ?? null) : null,
        transferId: tx.transfer_id,
        isRefund: tx.is_refund,
      });
    }
    if (page.length < pageSize) break;
  }

  const plan = planBillReconciliation(bills, transactions);
  const reconciled: ReconciledBill[] = [];
  for (const match of plan.matches) {
    const { data: updated, error: updateError } = await db
      .from("bills")
      .update({ status: "pago", paid_transaction_id: match.transaction.id })
      .eq("id", match.bill.id)
      .eq("owner_id", ownerId)
      .eq("status", "aberto")
      .select("id");
    if (updateError) {
      errors.push(`conciliação ${match.bill.id}: ${updateError.message}`);
      continue;
    }
    if (updated && updated.length > 0) reconciled.push(toReconciledBill(match));
  }

  return {
    reconciled,
    ambiguous: plan.ambiguous.map((entry) => entry.billId),
    errors,
  };
}

/**
 * Executes one import run: parse → qualify/dedupe → ensure categories →
 * insert new transactions → §3.14 reconcile → record `import_batches`.
 * Re-importing an already imported CSV inserts 0 rows and records a batch
 * with `imported = 0` and `duplicates = <all lines>`.
 */
export async function runImport(db: Db, input: ImportInput): Promise<ImportRunResult> {
  const filename = normalizeFilename(input.filename, input.source);

  let rows: ExtratoRow[];
  try {
    rows = parseExtratoCsv(input.source, input.csv);
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }

  const qualified = qualifyDuplicateOccurrences(rows);
  const existingHashes = await fetchExternalHashes(db, input.ownerId);
  const { inserted, duplicates } = dedupeRows(qualified, existingHashes);

  const errors: string[] = [];
  let imported = 0;
  let categories: Map<string, string>;

  try {
    categories = await ensureCategories(db, input.ownerId, inserted);
    const accounts = await fetchAccounts(db, input.ownerId);

    const plain: Record<string, unknown>[] = [];
    for (const row of inserted) {
      const accountId = resolveAccountId(accounts, input.source, row);
      if (!accountId) {
        errors.push(`row ${row.sourceRow}: unknown account for card ${row.card ?? "-"}`);
        continue;
      }
      const categoryId = categories.get(categoryKey(row.direction, row.category));
      if (!categoryId) {
        errors.push(`row ${row.sourceRow}: unknown category ${row.category}`);
        continue;
      }
      plain.push({
        owner_id: input.ownerId,
        occurred_on: row.occurredOn,
        account_id: accountId,
        direction: row.direction,
        amount_cents: row.amountCents,
        category_id: categoryId,
        description: row.description,
        detail: row.detail,
        source: "csv_import",
        is_refund: isRefundRow(row),
        external_hash: row.externalHash,
      });
    }

    if (plain.length > 0) {
      imported = await insertTransactions(db, plain, errors);
    }
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }

  let reconciled: ReconciledBill[] = [];
  let ambiguousBills: string[] = [];
  try {
    const reconciliation = await reconcileBills(db, input.ownerId, categories);
    reconciled = reconciliation.reconciled;
    ambiguousBills = reconciliation.ambiguous;
    errors.push(...reconciliation.errors);
  } catch (error) {
    errors.push(`conciliação: ${errorMessage(error)}`);
  }

  const fileSha256 = sha256Hex(input.csv);
  const { data: batchRow, error: batchError } = await db
    .from("import_batches")
    .insert({
      owner_id: input.ownerId,
      kind: input.source,
      filename,
      file_sha256: fileSha256,
      lines: rows.length,
      imported,
      duplicates: duplicates.length,
      errors,
    })
    .select("id")
    .maybeSingle();
  if (batchError) {
    return { ok: false, message: `import_batches insert: ${batchError.message}` };
  }

  return {
    ok: true,
    report: {
      batchId: (batchRow as { id: string } | null)?.id ?? null,
      kind: input.source,
      filename,
      fileSha256,
      lines: rows.length,
      imported,
      duplicates: duplicates.length,
      errors,
      reconciled,
      ambiguousBills,
    },
  };
}
