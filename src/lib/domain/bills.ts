import {
  Bill,
  type BillKind,
  type BillPrecision,
  type BillRecurrence,
  type BillStatus,
  type IsoDate,
} from "./schemas";

/**
 * Domain parser for `contas.csv` (accounts/debts ledger) -> `Bill` records.
 *
 * The CSV is the spreadsheet mirror (`tipo,id,descricao,valor_min,valor_max,
 * precisao,vencimento,status,recorrencia,fonte,obs,prioridade`); everything that
 * does not fit the `bills` table enum/constraints is normalized here:
 *   - BRL amounts (`valor_min`/`valor_max`) -> integer cents, never floats;
 *   - `precisao`: exato -> exact, estimado -> estimate, faixa -> range;
 *   - `status`: descontado -> pago (deducted in payroll, never counted twice),
 *     calote -> a_renegociar (assumed default: unpaid, outside forecast);
 *   - `recorrencia`: mensal -> monthly, semanal/vazio -> none (schema has only
 *     monthly|none, weekly is not representable);
 *   - `prioridade` (CSV uses 0..5) -> clamped to 1..3 (`bills.priority` check).
 */

export const CONTAS_CSV_COLUMNS = [
  "tipo",
  "id",
  "descricao",
  "valor_min",
  "valor_max",
  "precisao",
  "vencimento",
  "status",
  "recorrencia",
  "fonte",
  "obs",
  "prioridade",
] as const;

export type ContasCsvColumn = (typeof CONTAS_CSV_COLUMNS)[number];

/** RFC 4180 style CSV reader: handles quoted fields, embedded commas, quotes and CRLF. */
export function parseCsvRows(csv: string): string[][] {
  const text = csv.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      field = "";
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (inQuotes) throw new Error("malformed CSV: unterminated quoted field");
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

/**
 * Convert a BRL decimal string (`"21.21"`, `"2422.93"`, `"1.234,56"`) to integer
 * cents without ever going through floating point. Throws on anything that is
 * not a non-negative amount with at most 2 decimals (e.g. `"12.345"`).
 */
export function parseBrlToCents(raw: string): number {
  let text = raw.trim().replace(/\s/g, "");
  if (text.length === 0) throw new Error("empty BRL amount");
  if (text.startsWith("-")) throw new Error(`negative BRL amount: ${raw}`);
  text = text.replace(/^R\$/i, "");

  const hasComma = text.includes(",");
  const hasDot = text.includes(".");
  if (hasComma && hasDot) {
    // pt-BR thousands: 1.234,56
    text = text.replace(/\./g, "").replace(",", ".");
  } else if (hasComma) {
    text = text.replace(",", ".");
  }

  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new Error(`invalid BRL amount: ${raw}`);
  }
  const [whole, fraction = ""] = text.split(".") as [string, string | undefined];
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new Error(`BRL amount out of range: ${raw}`);
  return cents;
}

export function normalizeBillKind(raw: string): BillKind {
  const value = raw.trim().toLowerCase();
  if (value === "pagar" || value === "receber") return value;
  throw new Error(`invalid bill kind: ${raw}`);
}

export function normalizeBillPrecision(raw: string): BillPrecision {
  const value = raw.trim().toLowerCase();
  switch (value) {
    case "exato":
    case "exact":
      return "exact";
    case "estimado":
    case "estimate":
      return "estimate";
    case "faixa":
    case "range":
      return "range";
    default:
      throw new Error(`invalid bill precision: ${raw}`);
  }
}

const STATUS_ALIASES: Record<string, BillStatus> = {
  aberto: "aberto",
  pago: "pago",
  paga: "pago",
  recebido: "recebido",
  recebida: "recebido",
  condicional: "condicional",
  retido: "retido",
  retida: "retido",
  zerado: "zerado",
  a_renegociar: "a_renegociar",
  renegociar: "a_renegociar",
  descontado: "pago",
  calote: "a_renegociar",
};

export function normalizeBillStatus(raw: string): BillStatus {
  const key = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const status = STATUS_ALIASES[key];
  if (!status) throw new Error(`invalid bill status: ${raw}`);
  return status;
}

export function normalizeBillRecurrence(raw: string): BillRecurrence {
  const value = raw.trim().toLowerCase();
  if (value === "mensal" || value === "monthly") return "monthly";
  if (value === "" || value === "none" || value === "semanal" || value === "weekly") {
    return "none";
  }
  throw new Error(`invalid bill recurrence: ${raw}`);
}

export function normalizeBillPriority(raw: string): number {
  const value = raw.trim();
  if (!/^\d+$/.test(value)) throw new Error(`invalid bill priority: ${raw}`);
  const parsed = Number.parseInt(value, 10);
  if (parsed <= 1) return 1;
  if (parsed === 2) return 2;
  return 3;
}

function parseDueDate(raw: string): IsoDate | null {
  const value = raw.trim();
  if (value.length === 0) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`invalid due date: ${raw}`);
  const [y, m, d] = value.split("-").map((part) => Number.parseInt(part, 10)) as [
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    throw new Error(`invalid due date: ${raw}`);
  }
  return value;
}

function optionalText(raw: string): string | null {
  const value = raw.trim();
  return value.length === 0 ? null : value;
}

export type BillCsvRow = Partial<Record<ContasCsvColumn, string>>;

/** Convert one already-split CSV row (keyed by column name) into a validated `Bill`. */
export function parseBillRow(cells: BillCsvRow): Bill {
  const id = (cells.id ?? "").trim();
  const label = id.length > 0 ? `bill ${id}` : "bill";
  try {
    return Bill.parse({
      id,
      kind: normalizeBillKind(cells.tipo ?? ""),
      description: (cells.descricao ?? "").trim(),
      amountMinCents: parseBrlToCents(cells.valor_min ?? ""),
      amountMaxCents: parseBrlToCents(cells.valor_max ?? cells.valor_min ?? ""),
      precision: normalizeBillPrecision(cells.precisao ?? ""),
      dueOn: parseDueDate(cells.vencimento ?? ""),
      status: normalizeBillStatus(cells.status ?? ""),
      recurrence: normalizeBillRecurrence(cells.recorrencia ?? ""),
      source: optionalText(cells.fonte ?? ""),
      note: optionalText(cells.obs ?? ""),
      priority: normalizeBillPriority(cells.prioridade ?? ""),
      paidTransactionId: null,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${label}: ${reason}`);
  }
}

/** Map a header row to column indexes; validates that every expected column exists. */
export function mapContasHeader(header: string[]): Map<ContasCsvColumn, number> {
  const indexes = new Map<ContasCsvColumn, number>();
  header.forEach((name, index) => {
    const key = name.trim().toLowerCase() as ContasCsvColumn;
    if (CONTAS_CSV_COLUMNS.includes(key) && !indexes.has(key)) indexes.set(key, index);
  });
  const missing = CONTAS_CSV_COLUMNS.filter((column) => !indexes.has(column));
  if (missing.length > 0) {
    throw new Error(`contas.csv missing column(s): ${missing.join(", ")}`);
  }
  return indexes;
}

/** Parse the full `contas.csv` content into validated bills (37 rows on the fixture). */
export function parseContasCsv(csv: string): Bill[] {
  const rows = parseCsvRows(csv);
  const header = rows[0];
  if (!header) throw new Error("contas.csv is empty");
  const indexes = mapContasHeader(header);

  const seen = new Set<string>();
  const bills: Bill[] = [];
  for (const row of rows.slice(1)) {
    const cells: BillCsvRow = {};
    for (const column of CONTAS_CSV_COLUMNS) {
      cells[column] = row[indexes.get(column) as number] ?? "";
    }
    const bill = parseBillRow(cells);
    if (seen.has(bill.id)) throw new Error(`duplicate bill id: ${bill.id}`);
    seen.add(bill.id);
    bills.push(bill);
  }
  return bills;
}
