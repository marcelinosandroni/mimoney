import { createHash } from "node:crypto";
import { parseBrlToCents, parseCsvRows } from "./bills";
import {
  type Direction,
  Direction as DirectionSchema,
  type IsoDate,
  IsoDate as IsoDateSchema,
  type Label,
  Label as LabelSchema,
  type PositiveMoneyCents,
  PositiveMoneyCents as PositiveMoneyCentsSchema,
} from "./schemas";

/**
 * Domain parser for the two bank/card statements (`extrato`):
 *   - `caixa` (extrato-2026-12.csv): data,estabelecimento,tipo,valor,categoria,detalhe,fonte
 *   - `alelo`  (extrato-2026-alelo.csv): data,cartao,bandeira,tipo,valor,categoria,
 *     estabelecimento,detalhe,fonte
 *
 * Normalization rules:
 *   - BRL amounts (`"261.34"`, `"1.234,56"`) -> integer cents, never floats;
 *   - `direcao` derived from `tipo` (`entrada` -> in, `saida` -> out) and/or the
 *     amount sign (`-` -> out); an explicit sign conflicting with `tipo` throws;
 *   - empty `categoria` -> `a_classificar`;
 *   - BOM, CRLF, blank rows and RFC 4180 quoting (commas / escaped quotes inside
 *     fields) handled by `parseCsvRows`;
 *   - `externalHash` = sha256 hex of the canonical pipe-joined fields:
 *     `data|estabelecimento|tipo|valorCents|categoria|detalhe` and, for Alelo,
 *     a trailing `|cartao`. `valorCents` is canonical integer cents (so
 *     `1.0` and `1.00` dedupe together) and `categoria`/`detalhe` are already
 *     normalized (empty category -> `a_classificar`, empty detail -> `""`).
 */

export const IMPORT_SOURCES = ["caixa", "alelo"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export const CATEGORY_FALLBACK = "a_classificar";

export const CAIXA_CSV_COLUMNS = [
  "data",
  "estabelecimento",
  "tipo",
  "valor",
  "categoria",
  "detalhe",
  "fonte",
] as const;

export const ALELO_CSV_COLUMNS = [
  "data",
  "cartao",
  "bandeira",
  "tipo",
  "valor",
  "categoria",
  "estabelecimento",
  "detalhe",
  "fonte",
] as const;

export type ExtratoTipo = "entrada" | "saida";

export interface ExtratoRow {
  source: ImportSource;
  /** 1-based data row index (header excluded). */
  sourceRow: number;
  occurredOn: IsoDate;
  description: Label;
  /** Canonical Portuguese type kept for auditability / hashing. */
  tipo: ExtratoTipo;
  direction: Direction;
  amountCents: PositiveMoneyCents;
  category: string;
  detail: string | null;
  /** Alelo card number / identifier; null for Caixa rows. */
  card: string | null;
  /** Alelo card family (`bandeira`); null for Caixa rows. */
  cardBrand: string | null;
  /** Source document (`fonte` column), e.g. the PDF file name. */
  fonte: string | null;
  externalHash: string;
}

export interface ExternalHashInput {
  occurredOn: string;
  description: string;
  tipo: ExtratoTipo;
  amountCents: number;
  category: string;
  detail?: string | null;
  /**
   * Alelo card identifier. Omit/`null` for Caixa rows; passing a string
   * (even empty) appends a trailing `|cartao` segment.
   */
  card?: string | null;
}

/** Canonical sha256 dedupe hash: 64 lowercase hex chars. */
export function buildExternalHash(input: ExternalHashInput): string {
  const parts = [
    input.occurredOn.trim(),
    input.description.trim(),
    input.tipo,
    String(input.amountCents),
    input.category.trim(),
    (input.detail ?? "").trim(),
  ];
  if (input.card !== undefined && input.card !== null) {
    parts.push(input.card.trim());
  }
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

function stripAccents(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

interface ParsedTipo {
  tipo: ExtratoTipo;
  direction: Direction;
}

const TIPO_ALIASES: Record<string, ParsedTipo> = {
  entrada: { tipo: "entrada", direction: "in" },
  credito: { tipo: "entrada", direction: "in" },
  in: { tipo: "entrada", direction: "in" },
  saida: { tipo: "saida", direction: "out" },
  debito: { tipo: "saida", direction: "out" },
  out: { tipo: "saida", direction: "out" },
};

function normalizeTipo(raw: string, negative: boolean): ParsedTipo {
  const key = stripAccents(raw.trim().replace(/\s+/g, ""));
  const mapped = key.length > 0 ? TIPO_ALIASES[key] : undefined;
  if (key.length > 0 && !mapped) {
    throw new Error(`invalid tipo: ${raw}`);
  }
  if (negative) {
    if (mapped && mapped.tipo === "entrada") {
      throw new Error(`negative amount conflicts with tipo: ${raw}`);
    }
    return { tipo: "saida", direction: "out" };
  }
  if (!mapped) throw new Error("missing tipo");
  return mapped;
}

function parseSignedAmount(raw: string): { cents: number; negative: boolean } {
  let text = raw.trim();
  let negative = false;
  if (text.startsWith("-")) {
    negative = true;
    text = text.slice(1).trim();
  } else if (text.startsWith("+")) {
    text = text.slice(1).trim();
  }
  const cents = parseBrlToCents(text);
  return { cents, negative };
}

function optionalText(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  return value.length === 0 ? null : value;
}

function mapHeader(
  header: readonly string[],
  required: readonly string[],
  label: string,
): Map<string, number> {
  const indexes = new Map<string, number>();
  header.forEach((name, index) => {
    const key = name.trim().toLowerCase();
    if (key.length === 0) return;
    if (indexes.has(key)) throw new Error(`${label} duplicate column: ${key}`);
    indexes.set(key, index);
  });
  const missing = required.filter((column) => !indexes.has(column));
  if (missing.length > 0) {
    throw new Error(`${label} missing column(s): ${missing.join(", ")}`);
  }
  return indexes;
}

function cell(
  row: readonly string[],
  indexes: Map<string, number>,
  column: string,
): string {
  const index = indexes.get(column);
  if (index === undefined) throw new Error(`missing column index: ${column}`);
  return row[index] ?? "";
}

/**
 * Parse one statement CSV into typed cents rows with `externalHash`.
 * Throws with `<source> row <n>: <reason>` on malformed data.
 */
export function parseExtratoCsv(source: ImportSource, csv: string): ExtratoRow[] {
  const columns = source === "alelo" ? ALELO_CSV_COLUMNS : CAIXA_CSV_COLUMNS;
  const label = `extrato-${source}.csv`;
  const rawRows = parseCsvRows(csv);
  const header = rawRows[0];
  if (!header) throw new Error(`${label} is empty`);
  const indexes = mapHeader(header, columns, label);

  const rows: ExtratoRow[] = [];
  const dataRows = rawRows
    .slice(1)
    .filter((row) => row.some((value) => value.trim().length > 0));

  dataRows.forEach((rawRow, offset) => {
    const sourceRow = offset + 1;
    try {
      if (rawRow.length > header.length) {
        throw new Error(`row has ${rawRow.length} cells, expected ${header.length}`);
      }
      const occurredOn = IsoDateSchema.parse(cell(rawRow, indexes, "data").trim());
      const description = LabelSchema.parse(
        cell(rawRow, indexes, "estabelecimento").trim(),
      );
      const { cents, negative } = parseSignedAmount(cell(rawRow, indexes, "valor"));
      const amountCents = PositiveMoneyCentsSchema.parse(cents);
      const { tipo, direction: parsedDirection } = normalizeTipo(
        cell(rawRow, indexes, "tipo"),
        negative,
      );
      const direction = DirectionSchema.parse(parsedDirection);
      const rawCategory = cell(rawRow, indexes, "categoria").trim();
      const category = rawCategory.length === 0 ? CATEGORY_FALLBACK : rawCategory;
      const detail = optionalText(cell(rawRow, indexes, "detalhe"));
      const fonte = optionalText(cell(rawRow, indexes, "fonte"));

      const isAlelo = source === "alelo";
      const card = isAlelo ? optionalText(cell(rawRow, indexes, "cartao")) : null;
      const cardBrand = isAlelo ? optionalText(cell(rawRow, indexes, "bandeira")) : null;

      const externalHash = buildExternalHash({
        occurredOn,
        description,
        tipo,
        amountCents,
        category,
        detail,
        card: isAlelo ? (card ?? "") : null,
      });

      rows.push({
        source,
        sourceRow,
        occurredOn,
        description,
        tipo,
        direction,
        amountCents,
        category,
        detail,
        card,
        cardBrand,
        fonte,
        externalHash,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${label} row ${sourceRow}: ${reason}`);
    }
  });

  return rows;
}

/** Parse `extrato-2026-12.csv` (Caixa statement, 70 data rows on the fixture). */
export function parseCaixaCsv(csv: string): ExtratoRow[] {
  return parseExtratoCsv("caixa", csv);
}

/** Parse `extrato-2026-alelo.csv` (Alelo cards statement, 66 data rows on the fixture). */
export function parseAleloCsv(csv: string): ExtratoRow[] {
  return parseExtratoCsv("alelo", csv);
}

export interface DedupeResult {
  inserted: ExtratoRow[];
  duplicates: ExtratoRow[];
}

export type ExistingHash = string | { externalHash: string };

/**
 * Split parsed rows into insertable vs duplicate rows. `existing` accepts
 * already-persisted hashes (strings) or row objects. Duplicates inside the
 * same batch are also caught, matching the `external_hash` unique constraint:
 * the first occurrence is inserted, later identical rows are reported as
 * duplicates.
 */
export function dedupeRows(
  rows: readonly ExtratoRow[],
  existing: Iterable<ExistingHash> = [],
): DedupeResult {
  const seen = new Set<string>();
  for (const entry of existing) {
    seen.add(typeof entry === "string" ? entry : entry.externalHash);
  }
  const inserted: ExtratoRow[] = [];
  const duplicates: ExtratoRow[] = [];
  for (const row of rows) {
    if (seen.has(row.externalHash)) {
      duplicates.push(row);
    } else {
      seen.add(row.externalHash);
      inserted.push(row);
    }
  }
  return { inserted, duplicates };
}
