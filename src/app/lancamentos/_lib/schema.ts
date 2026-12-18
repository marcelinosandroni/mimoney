/**
 * Pure parsing for `/lancamentos` — searchParams filters and the transaction
 * form (FormData → `TransactionInput` from `lib/domain/schemas`).
 *
 * Kept framework-free so the page, the Server Actions and the unit tests share
 * the exact same validation rules. Money crosses the form boundary as text and
 * is converted to integer cents before zod sees it.
 */

import { z } from "zod";
import { TransactionInput } from "@/lib/domain/schemas";
import { parseBrlToCents } from "./format";

// ------------------------------------------------------------------- filters

export const LIST_LIMIT_OPTIONS = [25, 50, 100] as const;
export type ListLimit = (typeof LIST_LIMIT_OPTIONS)[number];
export const DEFAULT_LIST_LIMIT: ListLimit = 25;

export const FLASH_MESSAGES = {
  criado: "Lançamento criado.",
  editado: "Lançamento atualizado.",
  excluido: "Lançamento excluído.",
} as const;
export type FlashKind = keyof typeof FLASH_MESSAGES;

export interface LancamentosFilters {
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
  direction?: "in" | "out";
  page: number;
  limit: ListLimit;
  editId?: string;
  ok?: FlashKind;
}

export type SearchParamValue = string | string[] | undefined;
export type SearchParamsRecord = Record<string, SearchParamValue>;

const IsoDateSchema = z.iso.date();
const UuidSchema = z.uuid();

function first(value: SearchParamValue): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function isFlashKind(value: string): value is FlashKind {
  return Object.hasOwn(FLASH_MESSAGES, value);
}

function parsePage(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) return 1;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 100_000);
}

function parseLimit(raw: string | undefined): ListLimit {
  if (!raw) return DEFAULT_LIST_LIMIT;
  const parsed = Number(raw);
  return (LIST_LIMIT_OPTIONS as readonly number[]).includes(parsed)
    ? (parsed as ListLimit)
    : DEFAULT_LIST_LIMIT;
}

/**
 * Normalizes Next 16 `searchParams` into valid filters. Invalid values (bad
 * date, non-uuid id, unknown direction/limit/ok) are dropped instead of being
 * forwarded to Postgres, where a bad uuid would raise a query error.
 */
export function parseLancamentosSearchParams(
  params: SearchParamsRecord,
): LancamentosFilters {
  const filters: LancamentosFilters = {
    page: parsePage(first(params.page)),
    limit: parseLimit(first(params.limit)),
  };

  const from = first(params.from)?.trim();
  if (from && IsoDateSchema.safeParse(from).success) filters.from = from;

  const to = first(params.to)?.trim();
  if (to && IsoDateSchema.safeParse(to).success) filters.to = to;

  const accountId = first(params.accountId)?.trim();
  if (accountId && UuidSchema.safeParse(accountId).success) {
    filters.accountId = accountId;
  }

  const categoryId = first(params.categoryId)?.trim();
  if (categoryId && UuidSchema.safeParse(categoryId).success) {
    filters.categoryId = categoryId;
  }

  const direction = first(params.direction)?.trim();
  if (direction === "in" || direction === "out") filters.direction = direction;

  const editId = first(params.editar)?.trim();
  if (editId && UuidSchema.safeParse(editId).success) filters.editId = editId;

  const ok = first(params.ok)?.trim();
  if (ok && isFlashKind(ok)) filters.ok = ok;

  return filters;
}

type FilterOverrides = Partial<
  Pick<
    LancamentosFilters,
    | "from"
    | "to"
    | "accountId"
    | "categoryId"
    | "direction"
    | "page"
    | "limit"
    | "editId"
    | "ok"
  >
>;

/** Builds `/lancamentos?...` preserving the current filters, with overrides. */
export function buildLancamentosHref(
  current: LancamentosFilters,
  overrides: FilterOverrides = {},
): string {
  const next = { ...current, ...overrides };
  const params = new URLSearchParams();

  if (next.from) params.set("from", next.from);
  if (next.to) params.set("to", next.to);
  if (next.accountId) params.set("accountId", next.accountId);
  if (next.categoryId) params.set("categoryId", next.categoryId);
  if (next.direction) params.set("direction", next.direction);
  if (next.limit !== DEFAULT_LIST_LIMIT) params.set("limit", String(next.limit));
  if (next.page > 1) params.set("page", String(next.page));
  if (next.editId) params.set("editar", next.editId);
  if (next.ok) params.set("ok", next.ok);

  const query = params.toString();
  return query ? `/lancamentos?${query}` : "/lancamentos";
}

// ---------------------------------------------------------------------- form

export interface TransactionFormPreserve {
  source?: TransactionInput["source"];
  isRefund?: boolean;
  refundOfId?: string | null;
  transferId?: string | null;
}

export type ParseTransactionFormResult =
  | { success: true; data: TransactionInput }
  | { success: false; message: string; fieldErrors: Record<string, string> };

export interface TransactionActionState {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
}

export const INITIAL_TRANSACTION_ACTION_STATE: TransactionActionState = { ok: false };

export interface DeleteActionState {
  ok: boolean;
  message?: string;
}

export const INITIAL_DELETE_ACTION_STATE: DeleteActionState = { ok: false };

const FIELD_MESSAGES: Record<string, string> = {
  occurredOn: "Informe uma data válida.",
  accountId: "Selecione uma conta.",
  direction: "Selecione entrada ou saída.",
  amount: "Informe um valor maior que zero.",
  amountCents: "Informe um valor maior que zero.",
  description: "Informe uma descrição.",
  categoryId: "Categoria inválida.",
  detail: "Detalhe inválido.",
};

function readField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function blankToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Converts the pt-BR form into a validated `TransactionInput`.
 *
 * `preserve` carries the fields the UI does not edit (refund flags, source,
 * transfer id) from the existing row — never from hidden form inputs — so a
 * client cannot turn an ordinary row into a refund or a transfer leg.
 */
export function parseTransactionForm(
  formData: FormData,
  preserve: TransactionFormPreserve = {},
): ParseTransactionFormResult {
  const fieldErrors: Record<string, string> = {};

  const amountCents = parseBrlToCents(readField(formData, "amount"));
  if (amountCents === null) {
    fieldErrors.amount = "Valor inválido. Use, por exemplo, 1.234,56.";
  }

  const parsed = TransactionInput.safeParse({
    occurredOn: readField(formData, "occurredOn").trim(),
    accountId: readField(formData, "accountId").trim(),
    direction: readField(formData, "direction").trim(),
    amountCents: amountCents ?? 0,
    categoryId: blankToNull(readField(formData, "categoryId")),
    description: readField(formData, "description").trim(),
    detail: blankToNull(readField(formData, "detail")),
    source: preserve.source ?? "manual",
    isRefund: preserve.isRefund ?? false,
    refundOfId: preserve.refundOfId ?? null,
    transferId: preserve.transferId ?? null,
  });

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key !== "string") continue;
      const field = key === "amountCents" ? "amount" : key;
      if (!fieldErrors[field]) {
        fieldErrors[field] = FIELD_MESSAGES[field] ?? "Campo inválido.";
      }
    }
  }

  if (!parsed.success || Object.keys(fieldErrors).length > 0) {
    return { success: false, message: "Revise os campos destacados.", fieldErrors };
  }

  if (parsed.data.isRefund && parsed.data.direction !== "in") {
    const message = "Estornos são entradas: a direção deve ser entrada.";
    return { success: false, message, fieldErrors: { direction: message } };
  }

  return {
    success: true,
    data: {
      ...parsed.data,
      description: parsed.data.description.trim(),
      detail: parsed.data.detail?.trim() || null,
    },
  };
}
