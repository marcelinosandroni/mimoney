/**
 * MCP read tools (TASK-3.3 — plan §6.1).
 *
 * Pure layer: every tool validates its input with zod, calls ONE function of
 * `lib/domain/*` (never re-implements a business rule) and formats the result.
 * Database access is injected through `ReadSource`, so unit tests run the real
 * domain over in-memory fixtures and the HTTP/stdio dispatcher swaps in the
 * Supabase implementation (`./read-source.ts`).
 *
 * Tools (scope `read`):
 *   - get_balance(date?)          -> balance.ts (available + cards + outside)
 *   - list_transactions(from, to, account?, category?, direction?, q?, bill_id?,
 *                       include_transfers?, order?, limit?)
 *   - export_transactions(...)    -> same filters, pt-BR CSV, no row cap
 *   - get_realized(from, to)      -> realized.ts + refunds.ts flags
 *   - get_forecast(to?)           -> forecast.ts (salary from payroll.ts)
 *   - list_bills(status?, due_before?)
 *
 * Dates are ISO calendar days `YYYY-MM-DD` in America/Sao_Paulo semantics.
 * Money is always integer cents; `*Brl` strings are convenience formatting only.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  type BalanceAccount,
  type BalanceResult,
  type BalanceTransaction,
  computeBalance,
} from "@/lib/domain/balance";
import {
  computeForecast,
  type ForecastResult,
  type ForecastSalary,
  type ForecastScenario,
} from "@/lib/domain/forecast";
import { computeRealized, type RealizedResult } from "@/lib/domain/realized";
import { type Bill, BillStatus } from "@/lib/domain/schemas";
import type { ToolDefinition, ToolInputSchema } from "../registry";

// -------------------------------------------------------------------- source

/** One ledger row enriched with account/category names (snake->camel done in the source). */
export interface SourceTransaction {
  id: string;
  occurredOn: string;
  accountId: string;
  accountName: string;
  direction: "in" | "out";
  amountCents: number;
  categoryId: string | null;
  categoryName: string | null;
  description: string;
  detail: string | null;
  isRefund: boolean;
  refundOfId: string | null;
  transferId: string | null;
  source: string | null;
}

/** Data the tools need; inputs come from the DB in production and fixtures in tests. */
export interface ReadSource {
  accounts(ownerId: string): Promise<BalanceAccount[]>;
  transactions(ownerId: string): Promise<SourceTransaction[]>;
  bills(ownerId: string): Promise<Bill[]>;
  salary(ownerId: string): Promise<ForecastSalary | null>;
}

export interface ReadToolOptions {
  /** Returns "today" as `YYYY-MM-DD`; injectable for deterministic tests. */
  today?: () => string;
}

// ------------------------------------------------------------------- helpers

/** Current calendar day in America/Sao_Paulo (`YYYY-MM-DD`). */
export function todaySaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Formats integer cents as `R$ 1.892,56` without floating point. */
export function formatBrl(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}R$ ${whole},${frac}`;
}

function toInputSchema(schema: z.ZodType): ToolInputSchema {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return json as unknown as ToolInputSchema;
}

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

/** Runs the handler body, converting validation and domain errors into `isError` results. */
async function run<T>(
  toolName: string,
  schema: z.ZodType<T>,
  input: unknown,
  body: (value: T) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return fail(`Parâmetros inválidos para ${toolName}: ${describeIssues(parsed.error)}`);
  }
  try {
    return await body(parsed.data);
  } catch (error) {
    return fail(`${toolName} falhou: ${errorMessage(error)}`);
  }
}

function toBalanceTransaction(row: SourceTransaction): BalanceTransaction {
  return {
    account_id: row.accountId,
    direction: row.direction,
    amount_cents: row.amountCents,
    occurred_on: row.occurredOn,
    transfer_id: row.transferId,
    is_refund: row.isRefund,
    refund_of_id: row.refundOfId,
  };
}

// -------------------------------------------------------------- get_balance

const GetBalanceInput = z
  .object({
    date: z.iso
      .date()
      .optional()
      .describe("Data de referência YYYY-MM-DD (America/Sao_Paulo). Padrão: hoje."),
  })
  .strict();

function balancePayload(balance: BalanceResult): Record<string, unknown> {
  return {
    asOf: balance.asOf,
    availableCents: balance.availableCents,
    availableBrl: formatBrl(balance.availableCents),
    components: balance.components.map((line) => ({
      ...line,
      balanceBrl: formatBrl(line.balanceCents),
    })),
    cards: balance.cards.map((card) => ({
      ...card,
      balanceBrl: formatBrl(card.balanceCents),
    })),
    outside: balance.outside.map((line) => ({
      ...line,
      balanceBrl: formatBrl(line.balanceCents),
    })),
  };
}

// -------------------------------------------------------- list_transactions

const TransactionFilterShape = {
  from: z.iso.date().describe("Início do período (inclusive), YYYY-MM-DD."),
  to: z.iso.date().describe("Fim do período (inclusive), YYYY-MM-DD."),
  account: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Filtra por conta: id (uuid) ou nome (ex.: 'Caixa', 'VA', 'POD')."),
  category: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Filtra por categoria: id ou nome (ex.: 'comida', 'animais_galinheiro')."),
  direction: z
    .enum(["in", "out"])
    .optional()
    .describe("Direção: 'in' = entradas, 'out' = saídas."),
  q: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Busca textual (case-insensitive) em descrição e detalhe."),
  bill_id: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Filtra pelo lançamento que pagou esta conta (bills.paid_transaction_id). Conta inexistente ou ainda não paga → lista vazia (ou erro se o id não existir).",
    ),
  include_transfers: z
    .boolean()
    .optional()
    .describe(
      "Inclui pernas de transferência (transferId). Padrão: true (como antes). false remove transferências.",
    ),
  order: z
    .enum(["date_desc", "date_asc"])
    .optional()
    .describe(
      "Ordenação por data: 'date_desc' (padrão, mais recentes primeiro) ou 'date_asc'.",
    ),
};

function periodRefinement(value: { from: string; to: string }): boolean {
  return value.from <= value.to;
}

const PERIOD_REFINEMENT = {
  path: ["to"],
  message: "from deve ser <= to",
};

const ListTransactionsInput = z
  .object({
    ...TransactionFilterShape,
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("Máximo de lançamentos retornados (padrão 100, máximo 500)."),
  })
  .strict()
  .refine(periodRefinement, PERIOD_REFINEMENT);

const ExportTransactionsInput = z
  .object(TransactionFilterShape)
  .strict()
  .refine(periodRefinement, PERIOD_REFINEMENT);

type TransactionFilters = {
  from: string;
  to: string;
  account?: string;
  category?: string;
  direction?: "in" | "out";
  q?: string;
  bill_id?: string;
  include_transfers?: boolean;
  order?: "date_desc" | "date_asc";
};

const DEFAULT_TRANSACTION_LIMIT = 100;

function matchesText(needle: string, ...haystack: (string | null)[]): boolean {
  return haystack.some((value) => (value ?? "").toLowerCase().includes(needle));
}

/**
 * Applies the shared `list_transactions` / `export_transactions` filters.
 * `bill_id` resolves to the bill's `paidTransactionId`; an unknown bill id is
 * an error (a typo must not look like "no transactions"), an unpaid bill
 * simply yields zero rows.
 */
function filterTransactions(
  all: readonly SourceTransaction[],
  bills: readonly Bill[],
  query: TransactionFilters,
): SourceTransaction[] {
  let billPaidTransactionId: string | null | undefined;
  if (query.bill_id !== undefined) {
    const bill = bills.find((candidate) => candidate.id === query.bill_id);
    if (!bill) throw new Error(`conta (bill_id) não encontrada: ${query.bill_id}`);
    billPaidTransactionId = bill.paidTransactionId;
  }
  const accountNeedle = query.account?.toLowerCase();
  const categoryNeedle = query.category?.toLowerCase();
  const textNeedle = query.q?.toLowerCase();

  return all
    .filter((row) => row.occurredOn >= query.from && row.occurredOn <= query.to)
    .filter((row) => {
      if (query.direction && row.direction !== query.direction) return false;
      if (query.include_transfers === false && row.transferId !== null) return false;
      if (billPaidTransactionId !== undefined && row.id !== billPaidTransactionId) {
        return false;
      }
      if (
        accountNeedle &&
        row.accountId !== query.account &&
        row.accountName.toLowerCase() !== accountNeedle
      ) {
        return false;
      }
      if (
        categoryNeedle &&
        row.categoryId !== query.category &&
        (row.categoryName ?? "").toLowerCase() !== categoryNeedle
      ) {
        return false;
      }
      if (textNeedle && !matchesText(textNeedle, row.description, row.detail)) {
        return false;
      }
      return true;
    });
}

/** Sorts by date (`date_desc` default, newest first) then id ascending. */
function sortTransactions(
  rows: readonly SourceTransaction[],
  order: "date_desc" | "date_asc" = "date_desc",
): SourceTransaction[] {
  return [...rows].sort((a, b) => {
    if (a.occurredOn !== b.occurredOn) {
      const cmp = a.occurredOn < b.occurredOn ? -1 : 1;
      return order === "date_asc" ? cmp : -cmp;
    }
    return a.id.localeCompare(b.id);
  });
}

/** CSV columns (pt-BR headers, `;` delimiter, UTF-8, LF line endings). */
export const EXPORT_CSV_COLUMNS = [
  "Data",
  "Direção",
  "Conta",
  "Categoria",
  "Descrição",
  "Detalhe",
  "Valor (BRL)",
  "Valor (centavos)",
  "Estorno",
  "Transferência",
  "Origem",
  "ID",
] as const;

/** `-120,00` style: no thousands separator so spreadsheets parse the number. */
export function formatBrlPlain(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}

function csvField(value: string): string {
  return /[";\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Signed cents: `out` negative, `in` positive. */
function signedCents(row: SourceTransaction): number {
  return row.direction === "out" ? -row.amountCents : row.amountCents;
}

/** Renders ledger rows as pt-BR CSV (header + one line per row, no truncation). */
export function transactionsToCsv(rows: readonly SourceTransaction[]): string {
  const lines = [EXPORT_CSV_COLUMNS.join(";")];
  for (const row of rows) {
    const cents = signedCents(row);
    lines.push(
      [
        row.occurredOn,
        row.direction === "in" ? "Entrada" : "Saída",
        row.accountName,
        row.categoryName ?? "",
        row.description,
        row.detail ?? "",
        formatBrlPlain(cents),
        String(cents),
        row.isRefund ? "sim" : "não",
        row.transferId ?? "",
        row.source ?? "",
        row.id,
      ]
        .map(csvField)
        .join(";"),
    );
  }
  return `${lines.join("\n")}\n`;
}

function transactionView(row: SourceTransaction): Record<string, unknown> {
  return {
    id: row.id,
    occurredOn: row.occurredOn,
    direction: row.direction,
    amountCents: row.amountCents,
    amountBrl: formatBrl(row.amountCents),
    accountId: row.accountId,
    account: row.accountName,
    categoryId: row.categoryId,
    category: row.categoryName,
    description: row.description,
    detail: row.detail,
    isRefund: row.isRefund,
    refundOfId: row.refundOfId,
    transferId: row.transferId,
    source: row.source,
  };
}

// ------------------------------------------------------------- get_realized

const GetRealizedInput = z
  .object({
    from: z.iso.date().describe("Início do período (inclusive), YYYY-MM-DD."),
    to: z.iso.date().describe("Fim do período (inclusive), YYYY-MM-DD."),
  })
  .strict()
  .refine((value) => value.from <= value.to, {
    path: ["to"],
    message: "from deve ser <= to",
  });

export interface CategoryTotal {
  category: string;
  amountCents: number;
}

export interface DayTotal {
  date: string;
  entriesCents: number;
  exitsCents: number;
  netCents: number;
}

export interface RealizedBreakdown {
  byCategory: { entries: CategoryTotal[]; exits: CategoryTotal[] };
  byDay: DayTotal[];
}

const NO_CATEGORY = "sem_categoria";

/**
 * Per-category / per-day breakdown of the realized result.
 *
 * Which rows count is NOT decided here: it comes from `computeRealized`
 * (`consideredIds`, `partialRefundPurchaseIds`). A partially refunded purchase
 * contributes `amount - linked refunds in period`, mirroring `refunds.ts`.
 */
export function computeRealizedBreakdown(
  realized: RealizedResult,
  transactions: readonly SourceTransaction[],
): RealizedBreakdown {
  const considered = new Set(realized.consideredIds);
  const partial = new Set(realized.partialRefundPurchaseIds);
  const rowById = new Map(transactions.map((row) => [row.id, row]));

  const refundsByPurchase = new Map<string, number>();
  for (const row of transactions) {
    if (!row.isRefund || row.refundOfId === null) continue;
    if (row.occurredOn < realized.from || row.occurredOn > realized.to) continue;
    refundsByPurchase.set(
      row.refundOfId,
      (refundsByPurchase.get(row.refundOfId) ?? 0) + row.amountCents,
    );
  }

  const entryCategories = new Map<string, number>();
  const exitCategories = new Map<string, number>();
  const days = new Map<string, { entriesCents: number; exitsCents: number }>();

  for (const id of realized.consideredIds) {
    const row = rowById.get(id);
    if (!row || !considered.has(id)) continue;
    const amountCents =
      row.direction === "out" && partial.has(id)
        ? Math.max(0, row.amountCents - (refundsByPurchase.get(id) ?? 0))
        : row.amountCents;
    const category = row.categoryName ?? NO_CATEGORY;
    const day = days.get(row.occurredOn) ?? { entriesCents: 0, exitsCents: 0 };
    if (row.direction === "in") {
      entryCategories.set(category, (entryCategories.get(category) ?? 0) + amountCents);
      day.entriesCents += amountCents;
    } else {
      exitCategories.set(category, (exitCategories.get(category) ?? 0) + amountCents);
      day.exitsCents += amountCents;
    }
    days.set(row.occurredOn, day);
  }

  const sortCategories = (totals: Map<string, number>): CategoryTotal[] =>
    [...totals.entries()]
      .map(([category, amountCents]) => ({ category, amountCents }))
      .sort((a, b) =>
        b.amountCents !== a.amountCents
          ? b.amountCents - a.amountCents
          : a.category.localeCompare(b.category),
      );

  return {
    byCategory: {
      entries: sortCategories(entryCategories),
      exits: sortCategories(exitCategories),
    },
    byDay: [...days.entries()]
      .map(([date, totals]) => ({
        date,
        entriesCents: totals.entriesCents,
        exitsCents: totals.exitsCents,
        netCents: totals.entriesCents - totals.exitsCents,
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}

function realizedPayload(
  realized: RealizedResult,
  breakdown: RealizedBreakdown,
): Record<string, unknown> {
  return {
    from: realized.from,
    to: realized.to,
    entriesCents: realized.entriesCents,
    exitsCents: realized.exitsCents,
    netCents: realized.netCents,
    entriesBrl: formatBrl(realized.entriesCents),
    exitsBrl: formatBrl(realized.exitsCents),
    netBrl: formatBrl(realized.netCents),
    consideredCount: realized.consideredCount,
    grossCount: realized.grossCount,
    excluded: realized.excluded,
    refunds: realized.refunds,
    byCategory: breakdown.byCategory,
    byDay: breakdown.byDay,
  };
}

// ------------------------------------------------------------- get_forecast

const GetForecastInput = z
  .object({
    to: z.iso
      .date()
      .optional()
      .describe("Horizonte da previsão (YYYY-MM-DD). Padrão: 31/12 do ano de as_of."),
    as_of: z.iso
      .date()
      .optional()
      .describe(
        "Data de referência 'hoje' (YYYY-MM-DD, America/Sao_Paulo). Padrão: hoje.",
      ),
  })
  .strict();

/** Plan §3.15 / §3.3-4 scenarios; only those whose bills exist are offered. */
const FORECAST_SCENARIO_DEFS: readonly ForecastScenario[] = [
  {
    id: "arroz-60",
    label: "Se faltar arroz/flocão (−R$ 60)",
    addBills: [{ billId: "comida-base", amountCents: 6_000 }],
  },
  {
    id: "arroz-100",
    label: "Se faltar arroz/flocão (−R$ 100)",
    addBills: [{ billId: "comida-base", amountCents: 10_000 }],
  },
  {
    id: "advogado",
    label: "Se pagar o advogado vencido (fora do golden)",
    addBills: [{ billId: "advogado-1600" }],
  },
];

function buildForecastScenarios(bills: readonly Bill[]): ForecastScenario[] {
  const ids = new Set(bills.map((bill) => bill.id));
  return FORECAST_SCENARIO_DEFS.filter((scenario) =>
    (scenario.addBills ?? []).every((entry) => ids.has(entry.billId)),
  );
}

function forecastPayload(forecast: ForecastResult): Record<string, unknown> {
  return {
    ...forecast,
    disponivelHojeBrl: formatBrl(forecast.disponivelHojeCents),
    dinheiroFinalBrl: formatBrl(forecast.dinheiroFinalCents),
    totalBrl: formatBrl(forecast.totalCents),
  };
}

// --------------------------------------------------------------- list_bills

const ListBillsInput = z
  .object({
    status: BillStatus.optional().describe(
      "Status: aberto, pago, recebido, condicional, retido, zerado ou a_renegociar.",
    ),
    due_before: z.iso
      .date()
      .optional()
      .describe(
        "Só contas com vencimento até esta data (inclusive); contas sem vencimento ficam fora.",
      ),
  })
  .strict();

function compareBills(a: Bill, b: Bill): number {
  if (a.dueOn !== b.dueOn) {
    if (a.dueOn === null) return 1;
    if (b.dueOn === null) return -1;
    return a.dueOn < b.dueOn ? -1 : 1;
  }
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ------------------------------------------------------------- list_accounts

const ListAccountsInput = z
  .object({
    date: z.iso
      .date()
      .optional()
      .describe("Data de referência YYYY-MM-DD (America/Sao_Paulo). Padrão: hoje."),
  })
  .strict();

type AccountBucket = "available" | "cards" | "outside";

// --------------------------------------------------------------- tool builder

export function buildReadTools(
  source: ReadSource,
  options: ReadToolOptions = {},
): ToolDefinition[] {
  const today = options.today ?? (() => todaySaoPaulo());

  const getBalance: ToolDefinition = {
    name: "get_balance",
    title: "Saldo disponível",
    description:
      "Saldo disponível em uma data (padrão hoje, America/Sao_Paulo). Disponível = caixa + bancos + liquidez diária (CDB) das contas usáveis e fora de 'outside_balance'. Cartões (VA/POD/VR) ficam em 'cards', separados, e NUNCA entram no disponível; contas excluídas ficam em 'outside'. Valores em centavos (availableCents) e formatados em BRL (availableBrl).",
    scope: "read",
    inputSchema: toInputSchema(GetBalanceInput),
    handler: (input, context) =>
      run("get_balance", GetBalanceInput, input, async ({ date }) => {
        const asOf = date ?? today();
        const [accounts, transactions] = await Promise.all([
          source.accounts(context.ownerId),
          source.transactions(context.ownerId),
        ]);
        const balance = computeBalance({
          accounts,
          transactions: transactions.map(toBalanceTransaction),
          asOf,
        });
        return ok(balancePayload(balance));
      }),
  };

  const listTransactions: ToolDefinition = {
    name: "list_transactions",
    title: "Lançamentos do extrato",
    description:
      "Lista lançamentos do ledger no período [from, to] (inclusive), mais recentes primeiro (order: 'date_desc' padrão | 'date_asc'). Filtros opcionais: account (id ou nome), category (id ou nome), direction ('in'|'out'), q (busca em descrição/detalhe), bill_id (lançamento que pagou a conta), include_transfers (padrão true; false remove pernas de transferência) e limit (padrão 100, máx 500). Inclui estornos (isRefund) e pernas de transferência (transferId) — para totais realize use get_realized. Retorna count, totalCount (após filtros) e hasMore.",
    scope: "read",
    inputSchema: toInputSchema(ListTransactionsInput),
    handler: (input, context) =>
      run("list_transactions", ListTransactionsInput, input, async (query) => {
        const limit = query.limit ?? DEFAULT_TRANSACTION_LIMIT;
        const [all, bills] = await Promise.all([
          source.transactions(context.ownerId),
          query.bill_id !== undefined
            ? source.bills(context.ownerId)
            : Promise.resolve<Bill[]>([]),
        ]);
        const filtered = sortTransactions(
          filterTransactions(all, bills, query),
          query.order,
        );

        const page = filtered.slice(0, limit);
        return ok({
          from: query.from,
          to: query.to,
          count: page.length,
          totalCount: filtered.length,
          hasMore: filtered.length > page.length,
          limit,
          order: query.order ?? "date_desc",
          transactions: page.map(transactionView),
        });
      }),
  };

  const exportTransactions: ToolDefinition = {
    name: "export_transactions",
    title: "Exportar extrato (CSV)",
    description:
      "Exporta o extrato do período [from, to] (inclusive) em CSV pt-BR (delimitador ';', UTF-8, cabeçalho legível, valores em BRL e em centavos com sinal: saída negativa, entrada positiva). Mesmos filtros de list_transactions: account, category, direction, q, bill_id, include_transfers, order ('date_desc' padrão | 'date_asc') — sem limite de linhas (nunca trunca em 100/500). Retorna o CSV no content text e em structuredContent { from, to, count, filename, mimeType, delimiter, columns, csv }.",
    scope: "read",
    inputSchema: toInputSchema(ExportTransactionsInput),
    handler: (input, context) =>
      run("export_transactions", ExportTransactionsInput, input, async (query) => {
        const [all, bills] = await Promise.all([
          source.transactions(context.ownerId),
          query.bill_id !== undefined
            ? source.bills(context.ownerId)
            : Promise.resolve<Bill[]>([]),
        ]);
        const rows = sortTransactions(filterTransactions(all, bills, query), query.order);
        const csv = transactionsToCsv(rows);
        const filename = `extrato-${query.from}-a-${query.to}.csv`;
        return {
          content: [{ type: "text", text: csv }],
          structuredContent: {
            from: query.from,
            to: query.to,
            count: rows.length,
            order: query.order ?? "date_desc",
            filename,
            mimeType: "text/csv; charset=utf-8",
            delimiter: ";",
            columns: [...EXPORT_CSV_COLUMNS],
            csv,
          },
        };
      }),
  };

  const getRealized: ToolDefinition = {
    name: "get_realized",
    title: "Realizado do período",
    description:
      "Realizado de [from, to] (inclusive): entradas (sem estornos e sem transferências), saídas (compras anuladas por estorno integral saem; estorno parcial desconta da saída), sobra (netCents), contagem de lançamentos considerados, resumo de estornos e quebras por categoria (byCategory.entries/exits) e por dia (byDay). Valores em centavos.",
    scope: "read",
    inputSchema: toInputSchema(GetRealizedInput),
    handler: (input, context) =>
      run("get_realized", GetRealizedInput, input, async ({ from, to }) => {
        const transactions = await source.transactions(context.ownerId);
        const realized = computeRealized({
          transactions: transactions.map((row) => ({
            id: row.id,
            occurredOn: row.occurredOn,
            direction: row.direction,
            amountCents: row.amountCents,
            isRefund: row.isRefund,
            refundOfId: row.refundOfId,
            transferId: row.transferId,
          })),
          from,
          to,
        });
        const breakdown = computeRealizedBreakdown(realized, transactions);
        return ok(realizedPayload(realized, breakdown));
      }),
  };

  const getForecast: ToolDefinition = {
    name: "get_forecast",
    title: "Previsão de saldo",
    description:
      "Previsão de caixa dia a dia de as_of (padrão hoje) até 'to' (padrão 31/12 do ano): saldo acumulado, contas em aberto no período, salário líquido previsto (payroll), carga dos cartões VA/POD em bucket separado (nunca no dinheiro) e cenários (ex.: se faltar arroz −60/−100, advogado fora do golden). Valores em centavos; dinheiroFinalCents + cartoes = totalCents.",
    scope: "read",
    inputSchema: toInputSchema(GetForecastInput),
    handler: (input, context) =>
      run("get_forecast", GetForecastInput, input, async ({ to, as_of }) => {
        const asOfDate = as_of ?? today();
        const [accounts, transactions, bills, salary] = await Promise.all([
          source.accounts(context.ownerId),
          source.transactions(context.ownerId),
          source.bills(context.ownerId),
          source.salary(context.ownerId),
        ]);
        const forecast = computeForecast({
          asOfDate,
          ...(to ? { horizonDate: to } : {}),
          balance: {
            accounts,
            transactions: transactions.map(toBalanceTransaction),
          },
          bills,
          ...(salary ? { salary } : {}),
          scenarios: buildForecastScenarios(bills),
        });
        return ok(forecastPayload(forecast));
      }),
  };

  const listBills: ToolDefinition = {
    name: "list_bills",
    title: "Contas e dívidas",
    description:
      "Lista contas/dívidas (tabela bills, espelho de contas.csv) ordenadas por vencimento (sem data por último), prioridade e id. Filtros opcionais: status (aberto, pago, recebido, condicional, retido, zerado, a_renegociar) e due_before (vencimento até a data, inclusive; exclui contas sem vencimento). Valores em centavos (amountMinCents/amountMaxCents).",
    scope: "read",
    inputSchema: toInputSchema(ListBillsInput),
    handler: (input, context) =>
      run("list_bills", ListBillsInput, input, async ({ status, due_before }) => {
        const bills = await source.bills(context.ownerId);
        const filtered = bills
          .filter((bill) => (status ? bill.status === status : true))
          .filter((bill) =>
            due_before ? bill.dueOn !== null && bill.dueOn <= due_before : true,
          )
          .sort(compareBills);
        return ok({ count: filtered.length, bills: filtered });
      }),
  };

  const listAccounts: ToolDefinition = {
    name: "list_accounts",
    title: "Contas com saldo",
    description:
      "Lista as contas ativas do dono com o saldo atual em uma data (padrão hoje, America/Sao_Paulo), pela mesma regra do get_balance (caixa + bancos + liquidez; cartões em bucket próprio; contas não usáveis ou outside_balance fora do disponível). Cada conta traz kind, usable, outsideBalance, cardMask, openingCents, transactionsCents, balanceCents e bucket (available|cards|outside). Valores em centavos e BRL formatado.",
    scope: "read",
    inputSchema: toInputSchema(ListAccountsInput),
    handler: (input, context) =>
      run("list_accounts", ListAccountsInput, input, async ({ date }) => {
        const asOf = date ?? today();
        const [accounts, transactions] = await Promise.all([
          source.accounts(context.ownerId),
          source.transactions(context.ownerId),
        ]);
        const balance = computeBalance({
          accounts,
          transactions: transactions.map(toBalanceTransaction),
          asOf,
        });

        const lines = new Map<
          string,
          {
            bucket: AccountBucket;
            openingCents: number;
            transactionsCents: number;
            balanceCents: number;
          }
        >();
        for (const line of balance.components) {
          lines.set(line.accountId, {
            bucket: "available",
            openingCents: line.openingCents,
            transactionsCents: line.transactionsCents,
            balanceCents: line.balanceCents,
          });
        }
        for (const line of balance.cards) {
          lines.set(line.accountId, {
            bucket: "cards",
            openingCents: line.openingCents,
            transactionsCents: line.transactionsCents,
            balanceCents: line.balanceCents,
          });
        }
        for (const line of balance.outside) {
          lines.set(line.accountId, {
            bucket: "outside",
            openingCents: line.openingCents,
            transactionsCents: line.transactionsCents,
            balanceCents: line.balanceCents,
          });
        }

        const rows = accounts.map((account) => {
          const line = lines.get(account.id);
          if (!line) {
            throw new Error(`conta ${account.id} ficou fora do cálculo de saldo`);
          }
          return {
            id: account.id,
            name: account.name ?? account.id,
            kind: account.kind,
            usable: account.usable ?? true,
            outsideBalance: account.outside_balance ?? false,
            cardMask: account.card_mask ?? null,
            openingCents: line.openingCents,
            transactionsCents: line.transactionsCents,
            balanceCents: line.balanceCents,
            balanceBrl: formatBrl(line.balanceCents),
            bucket: line.bucket,
          };
        });

        return ok({
          asOf,
          count: rows.length,
          availableCents: balance.availableCents,
          availableBrl: formatBrl(balance.availableCents),
          accounts: rows,
        });
      }),
  };

  return [
    getBalance,
    listAccounts,
    listTransactions,
    exportTransactions,
    getRealized,
    getForecast,
    listBills,
  ];
}
