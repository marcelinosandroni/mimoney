/**
 * TASK-2.2 — idempotent fixture seed/import into Supabase (plan §3.13 / §3.14).
 *
 * `pnpm import:fixtures` (reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 * and ALLOWED_EMAIL from .env.local — secrets are never printed):
 *   1. ensures the single owner user, the accounts (Caixa, C6, CDB 100% CDI,
 *      VA/POD/VR/cartão antigo with usable/outside_balance per §3.2–3.6) and the
 *      categories (§3.9 plus every category seen in the statements);
 *   2. imports both statements through `src/lib/domain/csv-import.ts`
 *      (parse -> external_hash -> dedupe) into `transactions` and records one
 *      `import_batches` row per file (filename, sha256, lines, imported,
 *      duplicates, errors);
 *   3. marks estornos (`is_refund`) and persists refund->purchase links
 *      (`refund_of_id`) using the `refunds.ts` auto-pairing rule;
 *   4. models the CDB 100% CDI apply (16/12) and redeem (18/12, saldos.json) as
 *      neutral transfer pairs through the `create_transfer` RPC — the CDB
 *      statement row becomes the `out` leg of the apply, keeping its
 *      `external_hash` so re-imports still dedupe;
 *   5. seeds `bills` from contas.csv and reconciles `galinhas-jean` (§3.14) as
 *      `pago` pointing at the existing 18/12 R$ 110,00 saída; no second saída;
 *   6. reads everything back from the database and asserts the golden numbers
 *      via `lib/domain`: entrou R$ 10.247,00, saiu R$ 8.129,49, 110 lançamentos
 *      (§3.13) and disponível R$ 1.892,56 em 18/12.
 *
 * Idempotent: a second run inserts 0 transactions and reports every row as a
 * duplicate; accounts/categories/bills are upserted and transfers/refund links
 * are reused. Exit code 1 when any golden check fails.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ExtratoRow, ImportSource } from "../src/lib/domain/csv-import.ts";

// Node strips TS types on 22.24 but does not resolve the extensionless relative
// imports inside `src/lib/domain/*`; register a resolver hook before importing.
register(
  "data:text/javascript," +
    encodeURIComponent(
      [
        "export async function resolve(specifier, context, nextResolve) {",
        '  if (specifier.startsWith(".") && !/\\.[a-z0-9]+$/i.test(specifier) && context.parentURL) {',
        '    return nextResolve(specifier + ".ts", context);',
        "  }",
        "  return nextResolve(specifier, context);",
        "}",
      ].join("\n"),
    ),
);

const { dedupeRows, parseAleloCsv, parseCaixaCsv } = await import(
  "../src/lib/domain/csv-import.ts"
);
const { computeRefundNet } = await import("../src/lib/domain/refunds.ts");
const { computeRealized } = await import("../src/lib/domain/realized.ts");
const { computeBalance } = await import("../src/lib/domain/balance.ts");
const { parseContasCsv } = await import("../src/lib/domain/bills.ts");

type Db = SupabaseClient;

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const FIXTURES = resolve(ROOT, "tests/fixtures/financeiro");

/** Golden window: 30/11–18/12 (§3.1 / §3.13). */
const PERIOD_FROM = "2026-11-30";
const PERIOD_TO = "2026-12-18";
const AS_OF = PERIOD_TO;

const GALINHAS_BILL_ID = "galinhas-jean";
/** §3.14: the 18/12 saída (animais_galinheiro) that already pays the bill. */
const GALINHAS_ON = "2026-12-18";
const GALINHAS_CENTS = 11_000;

const EXPECTED = {
  entriesCents: 1_024_700,
  exitsCents: 812_949,
  netCents: 211_751,
  consideredCount: 110,
  availableCents: 189_256,
};

// --------------------------------------------------------------------- env

interface Env {
  url: string;
  serviceKey: string;
  ownerEmail: string;
}

function readEnv(): Env {
  const file = readFileSync(resolve(ROOT, ".env.local"), "utf8");
  const values = new Map<string, string>();
  for (const line of file.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1]) {
      values.set(match[1], (match[2] ?? "").trim().replace(/^["']|["']$/g, ""));
    }
  }
  const get = (key: string): string => {
    const fromShell = process.env[key];
    const value = fromShell && fromShell.length > 0 ? fromShell : values.get(key);
    if (!value) throw new Error(`missing ${key} in .env.local`);
    return value;
  };
  return {
    url: get("NEXT_PUBLIC_SUPABASE_URL"),
    serviceKey: get("SUPABASE_SERVICE_ROLE_KEY"),
    ownerEmail: get("ALLOWED_EMAIL").toLowerCase(),
  };
}

// ------------------------------------------------------------------ seeds

type AccountKind = "cash" | "bank" | "liquidity" | "card";

interface AccountSpec {
  name: string;
  kind: AccountKind;
  institution: string | null;
  cardMask: string | null;
  usable: boolean;
  outsideBalance: boolean;
  openingCents: number;
  note: string;
}

/**
 * Openings come from tests/fixtures/financeiro/saldos.json (data_base 17/12) and
 * make 18/12 land on the golden balance: caixa 1.891,17 + C6 1,39 = 1.892,56.
 * `opening_cents` = saldo antes do extrato (02/12) = 1,17 (17/12) + 6,70 gastos.
 */
const ACCOUNTS: readonly AccountSpec[] = [
  {
    name: "Caixa",
    kind: "cash",
    institution: "Caixa Econômica Federal",
    cardMask: null,
    usable: true,
    outsideBalance: false,
    openingCents: 787,
    note: "Conta Caixa (extrato 02–18/12). Abertura 7,87 calibrada por saldos.json: 1,17 em 17/12 + resgate CDB 2.000 em 18/12 − 110 galinhas = 1.891,17.",
  },
  {
    name: "C6",
    kind: "bank",
    institution: "C6 Bank",
    cardMask: null,
    usable: true,
    outsideBalance: false,
    openingCents: 139,
    note: "Saldo 1,39 em 18/12 (saldos.json); sem lançamentos no extrato.",
  },
  {
    name: "CDB 100% CDI",
    kind: "liquidity",
    institution: "Caixa Econômica Federal",
    cardMask: null,
    usable: true,
    outsideBalance: false,
    openingCents: 0,
    note: "Liquidez diária (resgate D+1): aplicado 16/12, resgatado 18/12 — pernas de transferência neutras no realizado (§3.2/§3.11).",
  },
  {
    name: "VA",
    kind: "card",
    institution: "Alelo",
    cardMask: "5011",
    usable: true,
    outsideBalance: false,
    openingCents: 0,
    note: "Cartão VA 5011 — mercado de Acopiara (comida); recebe R$ 2.000 em 31/12 (§3.4).",
  },
  {
    name: "POD",
    kind: "card",
    institution: "Alelo",
    cardMask: "7059",
    usable: false,
    outsideBalance: true,
    openingCents: 0,
    note: "Cartão POD 7059 — farmácia/clínicas/internet; saldo 26,81 fica FORA do disponível por decisão do titular (§3.5).",
  },
  {
    name: "VR",
    kind: "card",
    institution: "Alelo",
    cardMask: "0012",
    usable: false,
    outsideBalance: true,
    openingCents: 0,
    note: "Cartão VR 0012 — não será usado mais, não recebe carga (§3.6).",
  },
  {
    name: "Cartão antigo",
    kind: "card",
    institution: "Alelo",
    cardMask: "0014",
    usable: false,
    outsideBalance: true,
    openingCents: 0,
    note: "Cartão 0014 dormente desde jun/2026 (saldos.json excluidos).",
  },
];

/** §3.9 categories (statement categories not listed there are added from data). */
const SEED_OUT_CATEGORIES = [
  "comida",
  "presente_natal_familia",
  "compras_ana",
  "pagamento_divida",
  "transporte",
  "farmacia",
  "compras_marcelino",
  "a_classificar",
  "telefonia_internet",
  "animais_galinheiro",
  "lavanderia",
  "pix_pessoa",
  "conta_secundaria",
  "rifa",
  "assinatura",
  "reserva_investimento",
  "transferencia_saldo",
] as const;

const SEED_IN_CATEGORIES = [
  "beneficio",
  "salario_vale",
  "aluguel_recebido",
  "beneficio_social",
  "emprestimo_recebido",
  "estorno",
  "transferencia_saldo",
  "compras_ana",
  "transporte",
] as const;

const SOURCES: readonly { kind: ImportSource; filename: string }[] = [
  { kind: "caixa", filename: "extrato-2026-12.csv" },
  { kind: "alelo", filename: "extrato-2026-alelo.csv" },
];

// --------------------------------------------------------------- db types

interface AccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  card_mask: string | null;
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number;
}

interface TransactionRow {
  id: string;
  occurred_on: string;
  direction: "in" | "out";
  amount_cents: number;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
  description?: string;
  detail?: string | null;
  category_id?: string | null;
  account_id?: string;
}

// ------------------------------------------------------------------ helpers

async function ensureOwner(db: Db, email: string): Promise<string> {
  const listed = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listed.error) throw new Error(`listUsers: ${listed.error.message}`);
  const found = listed.data.users.find((user) => user.email?.toLowerCase() === email);
  if (found) return found.id;
  const created = await db.auth.admin.createUser({ email, email_confirm: true });
  if (created.error || !created.data.user) {
    throw new Error(`createUser: ${created.error?.message ?? "no user returned"}`);
  }
  return created.data.user.id;
}

async function ensureAccounts(db: Db, ownerId: string): Promise<AccountRow[]> {
  const payload = ACCOUNTS.map((account) => ({
    owner_id: ownerId,
    name: account.name,
    kind: account.kind,
    institution: account.institution,
    card_mask: account.cardMask,
    usable: account.usable,
    outside_balance: account.outsideBalance,
    opening_cents: account.openingCents,
    is_active: true,
    note: account.note,
  }));
  const { error } = await db
    .from("accounts")
    .upsert(payload, { onConflict: "owner_id,name" });
  if (error) throw new Error(`accounts upsert: ${error.message}`);
  const { data, error: selectError } = await db
    .from("accounts")
    .select("id, name, kind, card_mask, usable, outside_balance, opening_cents")
    .eq("owner_id", ownerId);
  if (selectError) throw new Error(`accounts select: ${selectError.message}`);
  return (data ?? []) as AccountRow[];
}

function categoryKey(direction: "in" | "out", name: string): string {
  return `${direction}:${name}`;
}

async function ensureCategories(
  db: Db,
  ownerId: string,
  rows: readonly ExtratoRow[],
): Promise<Map<string, string>> {
  const specs = new Map<string, { name: string; direction: "in" | "out" }>();
  for (const name of SEED_OUT_CATEGORIES) {
    specs.set(categoryKey("out", name), { name, direction: "out" });
  }
  for (const name of SEED_IN_CATEGORIES) {
    specs.set(categoryKey("in", name), { name, direction: "in" });
  }
  for (const row of rows) {
    const key = categoryKey(row.direction, row.category);
    if (!specs.has(key)) specs.set(key, { name: row.category, direction: row.direction });
  }
  const payload = [...specs.values()].map((spec) => ({
    owner_id: ownerId,
    name: spec.name,
    direction: spec.direction,
  }));
  const { error } = await db
    .from("categories")
    .upsert(payload, { onConflict: "owner_id,name,direction" });
  if (error) throw new Error(`categories upsert: ${error.message}`);
  const { data, error: selectError } = await db
    .from("categories")
    .select("id, name, direction")
    .eq("owner_id", ownerId);
  if (selectError) throw new Error(`categories select: ${selectError.message}`);
  const byKey = new Map<string, string>();
  for (const row of (data ?? []) as { id: string; name: string; direction: string }[]) {
    byKey.set(categoryKey(row.direction as "in" | "out", row.name), row.id);
  }
  return byKey;
}

/**
 * §3.13 refund criterion (same as the realized/refund test fixtures).
 */
function isRefundRow(row: ExtratoRow): boolean {
  if (row.direction !== "in") return false;
  return (
    row.category === "estorno" ||
    /estorno/i.test(row.detail ?? "") ||
    row.description.toLocaleLowerCase("pt-BR").startsWith("devolucao")
  );
}

/**
 * The fixtures contain 3 pairs of lines identical in every hashed field (2 in
 * Caixa: 11,10 compra + 11,10 estorno; 1 in Alelo: 15,99 POD). They are
 * distinct transactions (the golden count of 110 needs them), but
 * `transactions.external_hash` is UNIQUE. The first occurrence keeps the
 * canonical hash; the n-th occurrence gets sha256(`<canonical>#<n>`) — still
 * 64 lowercase hex, deterministic and stable across re-imports, so a second
 * run still maps every line to an existing hash and reports 100% duplicates.
 */
function qualifyDuplicateOccurrences(rows: readonly ExtratoRow[]): ExtratoRow[] {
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

async function fetchExternalHashes(db: Db, ownerId: string): Promise<Set<string>> {
  const hashes = new Set<string>();
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db
      .from("transactions")
      .select("external_hash")
      .eq("owner_id", ownerId)
      .not("external_hash", "is", null)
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

// --------------------------------------------------------------- transfers

interface TransferSpec {
  kind: "cdb_apply" | "cdb_redeem" | "internal";
  fromAccountId: string;
  toAccountId: string;
  amountCents: number;
  occurredOn: string;
  note: string;
}

async function ensureTransfer(
  db: Db,
  ownerId: string,
  spec: TransferSpec,
): Promise<string> {
  const { data: existing, error } = await db
    .from("transfers")
    .select("id")
    .eq("owner_id", ownerId)
    .eq("kind", spec.kind)
    .eq("occurred_on", spec.occurredOn)
    .eq("amount_cents", spec.amountCents)
    .eq("from_account_id", spec.fromAccountId)
    .eq("to_account_id", spec.toAccountId)
    .limit(1);
  if (error) throw new Error(`transfers select: ${error.message}`);
  const hit = ((existing ?? []) as { id: string }[])[0];
  if (hit) return hit.id;

  const { data, error: rpcError } = await db.rpc("create_transfer", {
    p_from_account_id: spec.fromAccountId,
    p_to_account_id: spec.toAccountId,
    p_amount_cents: spec.amountCents,
    p_kind: spec.kind,
    p_occurred_on: spec.occurredOn,
    p_note: spec.note,
    p_owner_id: ownerId,
  });
  if (rpcError) throw new Error(`create_transfer(${spec.kind}): ${rpcError.message}`);
  const created = (Array.isArray(data) ? data[0] : data) as { id?: string } | null;
  if (!created?.id) throw new Error(`create_transfer(${spec.kind}) returned no id`);
  return created.id;
}

/**
 * CDB apply (statement row 16/12, R$ 2.000 `reserva_investimento`) and redeem
 * (saldos.json `liquidez_diaria.resgatado_em` 18/12, R$ 2.000) as neutral pairs.
 * The apply's `out` leg IS the statement row: attach its description/detail and
 * `external_hash` so the row is never imported twice and never counted (§3.11).
 */
async function ensureCdbTransfers(
  db: Db,
  ownerId: string,
  caixaId: string,
  cdbId: string,
  applyRow: ExtratoRow | undefined,
  redeemOn: string,
): Promise<void> {
  if (!applyRow) throw new Error("cdb apply row not found in caixa statement");
  const amountCents = applyRow.amountCents;
  const applyTransferId = await ensureTransfer(db, ownerId, {
    kind: "cdb_apply",
    fromAccountId: caixaId,
    toAccountId: cdbId,
    amountCents,
    occurredOn: applyRow.occurredOn,
    note: applyRow.detail ?? "aplicado 100% CDI, resgate em 1 dia",
  });
  const { error: attachError } = await db
    .from("transactions")
    .update({
      source: "csv_import",
      description: applyRow.description,
      detail: applyRow.detail,
      external_hash: applyRow.externalHash,
    })
    .eq("transfer_id", applyTransferId)
    .eq("direction", "out")
    .eq("account_id", caixaId);
  if (attachError) {
    throw new Error(`cdb_apply leg attach: ${attachError.message}`);
  }

  await ensureTransfer(db, ownerId, {
    kind: "cdb_redeem",
    fromAccountId: cdbId,
    toAccountId: caixaId,
    amountCents,
    occurredOn: redeemOn,
    note: "resgate CDB 100% CDI (liquidez diária, D+1) — saldos.json",
  });
}

// ----------------------------------------------------------------- refunds

async function linkRefunds(
  db: Db,
  ownerId: string,
  categories: Map<string, string>,
): Promise<{ created: number; pairedCount: number; pendingCount: number }> {
  const { data, error } = await db
    .from("transactions")
    .select(
      "id, occurred_on, direction, amount_cents, is_refund, refund_of_id, transfer_id, description, detail, category_id",
    )
    .eq("owner_id", ownerId);
  if (error) throw new Error(`refund ledger select: ${error.message}`);
  const txs = (data ?? []) as TransactionRow[];
  const nameById = new Map<string, string>();
  for (const [key, id] of categories) {
    const name = key.slice(key.indexOf(":") + 1);
    nameById.set(id, name);
  }
  const ledger = txs.map((tx) => ({
    id: tx.id,
    occurredOn: tx.occurred_on,
    direction: tx.direction,
    amountCents: Number(tx.amount_cents),
    isRefund: tx.is_refund,
    refundOfId: tx.refund_of_id,
    transferId: tx.transfer_id,
    category: tx.category_id ? (nameById.get(tx.category_id) ?? null) : null,
    description: tx.description ?? null,
    detail: tx.detail ?? null,
    counterparty: tx.description ?? null,
  }));
  const net = computeRefundNet(ledger, { autoPair: true });
  const byId = new Map(txs.map((tx) => [tx.id, tx]));
  let created = 0;
  for (const pair of net.pairs) {
    const refund = byId.get(pair.refundId);
    if (!refund || refund.refund_of_id === pair.purchaseId) continue;
    const { error: updateError } = await db
      .from("transactions")
      .update({ refund_of_id: pair.purchaseId })
      .eq("id", pair.refundId)
      .eq("owner_id", ownerId);
    if (updateError) throw new Error(`refund link update: ${updateError.message}`);
    created += 1;
  }
  return {
    created,
    pairedCount: net.pairedCount,
    pendingCount: net.pendingCount,
  };
}

// ------------------------------------------------------------------- bills

async function seedBills(
  db: Db,
  ownerId: string,
  galinhasTransactionId: string,
): Promise<number> {
  const bills = parseContasCsv(readFileSync(resolve(FIXTURES, "contas.csv"), "utf8"));
  const payload = bills.map((bill) => {
    const reconciled = bill.id === GALINHAS_BILL_ID;
    return {
      id: bill.id,
      owner_id: ownerId,
      kind: bill.kind,
      description: bill.description,
      amount_min_cents: bill.amountMinCents,
      amount_max_cents: bill.amountMaxCents,
      precision: bill.precision,
      due_on: bill.dueOn,
      // §3.14: already paid by the 18/12 statement saída.
      status: reconciled ? "pago" : bill.status,
      recurrence: bill.recurrence,
      source: bill.source ?? null,
      note: bill.note ?? null,
      priority: bill.priority,
      paid_transaction_id: reconciled ? galinhasTransactionId : bill.paidTransactionId,
    };
  });
  const { error } = await db.from("bills").upsert(payload, { onConflict: "id" });
  if (error) throw new Error(`bills upsert: ${error.message}`);
  return payload.length;
}

async function findGalinhasTransaction(
  db: Db,
  ownerId: string,
  animalsCategoryId: string | undefined,
): Promise<string> {
  if (!animalsCategoryId) throw new Error("missing animais_galinheiro category");
  const { data, error } = await db
    .from("transactions")
    .select("id")
    .eq("owner_id", ownerId)
    .eq("occurred_on", GALINHAS_ON)
    .eq("direction", "out")
    .eq("amount_cents", GALINHAS_CENTS)
    .eq("category_id", animalsCategoryId)
    .ilike("description", "%Jean Carlos%");
  if (error) throw new Error(`galinhas lookup: ${error.message}`);
  const hits = (data ?? []) as { id: string }[];
  if (hits.length !== 1) {
    throw new Error(
      `expected exactly 1 galinhas saída (18/12, 110,00), found ${hits.length}`,
    );
  }
  return hits[0]?.id ?? "";
}

// ------------------------------------------------------------------- main

interface ImportSummary {
  kind: ImportSource;
  filename: string;
  fileSha256: string;
  lines: number;
  imported: number;
  duplicates: number;
  errors: string[];
}

async function main(): Promise<void> {
  const env = readEnv();
  const db = createClient(env.url, env.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const ownerId = await ensureOwner(db, env.ownerEmail);
  const accounts = await ensureAccounts(db, ownerId);
  const accountByName = new Map(accounts.map((account) => [account.name, account]));
  const accountByCardMask = new Map(
    accounts
      .filter((account) => account.card_mask)
      .map((account) => [account.card_mask as string, account]),
  );

  const caixaPath = resolve(FIXTURES, "extrato-2026-12.csv");
  const aleloPath = resolve(FIXTURES, "extrato-2026-alelo.csv");
  const caixaText = readFileSync(caixaPath, "utf8");
  const aleloText = readFileSync(aleloPath, "utf8");
  const caixaRows = parseCaixaCsv(caixaText);
  const aleloRows = parseAleloCsv(aleloText);

  const categories = await ensureCategories(db, ownerId, [...caixaRows, ...aleloRows]);

  const caixaAccount = accountByName.get("Caixa");
  const cdbAccount = accountByName.get("CDB 100% CDI");
  if (!caixaAccount || !cdbAccount) throw new Error("Caixa/CDB accounts missing");

  const saldos = JSON.parse(readFileSync(resolve(FIXTURES, "saldos.json"), "utf8")) as {
    liquidez_diaria?: { aplicado_em?: string; resgatado_em?: string };
  };
  const redeemOn = saldos.liquidez_diaria?.resgatado_em;
  if (!redeemOn) throw new Error("saldos.json: liquidez_diaria.resgatado_em missing");

  const cdbApplyRow = caixaRows.find(
    (row) => row.category === "reserva_investimento" && row.direction === "out",
  );
  if (!cdbApplyRow) throw new Error("caixa statement: reserva_investimento row missing");

  const summaries: ImportSummary[] = [];

  for (const source of SOURCES) {
    const rows = source.kind === "caixa" ? caixaRows : aleloRows;
    const text = source.kind === "caixa" ? caixaText : aleloText;
    const fileSha256 = createHash("sha256").update(text, "utf8").digest("hex");
    const existing = await fetchExternalHashes(db, ownerId);
    const { inserted, duplicates } = dedupeRows(
      qualifyDuplicateOccurrences(rows),
      existing,
    );
    const errors: string[] = [];
    const plain: Record<string, unknown>[] = [];
    let imported = 0;

    for (const row of inserted) {
      if (row.source === "caixa" && row.externalHash === cdbApplyRow.externalHash) {
        // Represented by the CDB transfer's `out` leg (attached below).
        continue;
      }
      const accountId =
        source.kind === "caixa"
          ? caixaAccount.id
          : accountByCardMask.get(row.card ?? "")?.id;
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
        owner_id: ownerId,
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
      const { error } = await db.from("transactions").insert(plain);
      if (error)
        throw new Error(`transactions insert (${source.kind}): ${error.message}`);
      imported += plain.length;
    }

    if (source.kind === "caixa") {
      await ensureCdbTransfers(
        db,
        ownerId,
        caixaAccount.id,
        cdbAccount.id,
        cdbApplyRow,
        redeemOn,
      );
      const applyWasInserted = inserted.some(
        (row) => row.externalHash === cdbApplyRow.externalHash,
      );
      if (applyWasInserted) imported += 1;
    }

    const batch = {
      owner_id: ownerId,
      kind: source.kind,
      filename: source.filename,
      file_sha256: fileSha256,
      lines: rows.length,
      imported,
      duplicates: duplicates.length,
      errors,
    };
    const { error: batchError } = await db.from("import_batches").insert(batch);
    if (batchError) throw new Error(`import_batches insert: ${batchError.message}`);

    summaries.push({
      kind: source.kind,
      filename: source.filename,
      fileSha256,
      lines: rows.length,
      imported,
      duplicates: duplicates.length,
      errors,
    });
  }

  const refundLinks = await linkRefunds(db, ownerId, categories);

  const galinhasTransactionId = await findGalinhasTransaction(
    db,
    ownerId,
    categories.get(categoryKey("out", "animais_galinheiro")),
  );
  const billsSeeded = await seedBills(db, ownerId, galinhasTransactionId);

  // ------------------------------------------------------- read back + verify

  const { data: txnData, error: txnError } = await db
    .from("transactions")
    .select(
      "id, occurred_on, direction, amount_cents, is_refund, refund_of_id, transfer_id, account_id, description, category_id",
    )
    .eq("owner_id", ownerId);
  if (txnError) throw new Error(`transactions select: ${txnError.message}`);
  const txs = (txnData ?? []) as TransactionRow[];

  const realized = computeRealized({
    transactions: txs.map((tx) => ({
      id: tx.id,
      occurred_on: tx.occurred_on,
      direction: tx.direction,
      amount_cents: Number(tx.amount_cents),
      is_refund: tx.is_refund,
      refund_of_id: tx.refund_of_id,
      transfer_id: tx.transfer_id,
    })),
    from: PERIOD_FROM,
    to: PERIOD_TO,
  });

  const { data: accountData, error: accountError } = await db
    .from("accounts")
    .select("id, name, kind, usable, outside_balance, opening_cents, card_mask")
    .eq("owner_id", ownerId);
  if (accountError) throw new Error(`accounts select: ${accountError.message}`);

  const balance = computeBalance({
    accounts: ((accountData ?? []) as AccountRow[]).map((account) => ({
      id: account.id,
      name: account.name,
      kind: account.kind,
      usable: account.usable,
      outside_balance: account.outside_balance,
      opening_cents: Number(account.opening_cents),
      card_mask: account.card_mask,
    })),
    transactions: txs.map((tx) => ({
      account_id: tx.account_id ?? "",
      direction: tx.direction,
      amount_cents: Number(tx.amount_cents),
      occurred_on: tx.occurred_on,
      transfer_id: tx.transfer_id,
      is_refund: tx.is_refund,
      refund_of_id: tx.refund_of_id,
    })),
    asOf: AS_OF,
  });

  const { data: billData, error: billError } = await db
    .from("bills")
    .select("id, status, paid_transaction_id")
    .eq("id", GALINHAS_BILL_ID)
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (billError) throw new Error(`bills select: ${billError.message}`);

  const { data: batchData, error: batchSelectError } = await db
    .from("import_batches")
    .select(
      "kind, filename, file_sha256, lines, imported, duplicates, errors, created_at",
    )
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false })
    .limit(4);
  if (batchSelectError)
    throw new Error(`import_batches select: ${batchSelectError.message}`);

  const galinhasSaidas = txs.filter(
    (tx) =>
      tx.occurred_on === GALINHAS_ON &&
      tx.direction === "out" &&
      Number(tx.amount_cents) === GALINHAS_CENTS &&
      tx.category_id === categories.get(categoryKey("out", "animais_galinheiro")),
  );

  const mismatches: string[] = [];
  if (realized.entriesCents !== EXPECTED.entriesCents) {
    mismatches.push(`entries ${realized.entriesCents} != ${EXPECTED.entriesCents}`);
  }
  if (realized.exitsCents !== EXPECTED.exitsCents) {
    mismatches.push(`exits ${realized.exitsCents} != ${EXPECTED.exitsCents}`);
  }
  if (realized.netCents !== EXPECTED.netCents) {
    mismatches.push(`net ${realized.netCents} != ${EXPECTED.netCents}`);
  }
  if (realized.consideredCount !== EXPECTED.consideredCount) {
    mismatches.push(
      `considered ${realized.consideredCount} != ${EXPECTED.consideredCount}`,
    );
  }
  if (balance.availableCents !== EXPECTED.availableCents) {
    mismatches.push(`available ${balance.availableCents} != ${EXPECTED.availableCents}`);
  }
  if (billData?.status !== "pago") {
    mismatches.push(`galinhas bill status ${String(billData?.status)} != pago`);
  }
  if (billData?.paid_transaction_id !== galinhasTransactionId) {
    mismatches.push("galinhas bill paid_transaction_id mismatch");
  }
  if (galinhasSaidas.length !== 1) {
    mismatches.push(`galinhas saídas on 18/12 = ${galinhasSaidas.length} (expected 1)`);
  }
  if (refundLinks.pairedCount !== 8 || refundLinks.pendingCount !== 1) {
    mismatches.push(
      `refund links paired=${refundLinks.pairedCount} pending=${refundLinks.pendingCount} (expected 8/1)`,
    );
  }

  const report = {
    ok: mismatches.length === 0,
    mismatches,
    ownerId,
    accounts: (accountData ?? []).map((account) => ({
      name: (account as AccountRow).name,
      kind: (account as AccountRow).kind,
      usable: (account as AccountRow).usable,
      outsideBalance: (account as AccountRow).outside_balance,
      openingCents: Number((account as AccountRow).opening_cents),
    })),
    importRun: summaries,
    transactions: {
      total: txs.length,
      csvImported: txs.filter((tx) => !tx.transfer_id).length,
      transferLegs: txs.filter((tx) => tx.transfer_id).length,
      refunds: txs.filter((tx) => tx.is_refund).length,
    },
    realized: {
      from: realized.from,
      to: realized.to,
      entriesCents: realized.entriesCents,
      exitsCents: realized.exitsCents,
      netCents: realized.netCents,
      consideredCount: realized.consideredCount,
      grossCount: realized.grossCount,
      excluded: realized.excluded,
      refunds: realized.refunds,
    },
    balance: {
      asOf: balance.asOf,
      availableCents: balance.availableCents,
      components: balance.components.map((line) => ({
        name: line.name,
        balanceCents: line.balanceCents,
      })),
      cards: balance.cards.map((line) => ({
        name: line.name,
        cardMask: line.cardMask,
        balanceCents: line.balanceCents,
        usable: line.usable,
        outsideBalance: line.outsideBalance,
      })),
      outside: balance.outside.map((line) => ({
        name: line.name,
        balanceCents: line.balanceCents,
        reason: line.reason,
      })),
    },
    refundLinks,
    bills: {
      seeded: billsSeeded,
      galinhas: {
        id: GALINHAS_BILL_ID,
        status: billData?.status ?? null,
        paidTransactionId: billData?.paid_transaction_id ?? null,
        saidasOn18: galinhasSaidas.length,
      },
    },
    closestBatches: batchData ?? [],
    expected: EXPECTED,
  };

  console.log(JSON.stringify(report, null, 2));
  if (mismatches.length > 0) process.exitCode = 1;
}

await main();
