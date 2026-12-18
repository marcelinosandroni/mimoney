/**
 * Pure helpers for "pagar" / "receber" on `/contas` (TASK-6.2).
 *
 * Framework-free on purpose: the Server Action, the client form and the unit
 * tests share the same rules. Nothing here touches Supabase or Next.
 *
 * Rules implemented (plan §3.8 / §5 / §8 TASK-6.2):
 *  - one payment/receipt = one ledger transaction (`out` for pagar, `in` for
 *    receber) whose `external_hash` is deterministic (`bill:<bill_id>:<YYYY-MM>`)
 *    so a double click can never insert two transactions;
 *  - amount = bill amount when the bill is `exact` with min == max; otherwise
 *    the user must type the settled amount;
 *  - a bill that already carries `paid_transaction_id` (or is no longer `aberto`)
 *    is refused — never create a second transaction;
 *  - paying a `monthly` bill with `due_on` creates the next occurrence
 *    (`<base id>-<YYYY-MM>`, `due_on` + 1 calendar month, status `aberto`,
 *    `paid_transaction_id` null) — deterministic id so a retry is a no-op.
 */

import { z } from "zod";
import { type Bill, IsoDate } from "@/lib/domain/schemas";

// ------------------------------------------------------------------ options

export interface PayAccountOption {
  id: string;
  name: string;
  isActive: boolean;
}

export interface PayCategoryOption {
  id: string;
  name: string;
  direction: "in" | "out";
  isActive: boolean;
}

// ------------------------------------------------------------------- labels

export function payVerb(kind: Bill["kind"]): "Pagar" | "Receber" {
  return kind === "pagar" ? "Pagar" : "Receber";
}

export function paidStatusForKind(kind: Bill["kind"]): "pago" | "recebido" {
  return kind === "pagar" ? "pago" : "recebido";
}

export function directionForKind(kind: Bill["kind"]): "out" | "in" {
  return kind === "pagar" ? "out" : "in";
}

/** A bill only needs a typed amount when it is not exact or min != max. */
export function billNeedsAmount(
  bill: Pick<Bill, "precision" | "amountMinCents" | "amountMaxCents">,
): boolean {
  return !(
    bill.precision === "exact" &&
    bill.amountMinCents === bill.amountMaxCents &&
    bill.amountMinCents > 0
  );
}

/** Only `aberto` bills without a linked transaction can be paid/received. */
export function canPayBill(bill: Pick<Bill, "status" | "paidTransactionId">): boolean {
  return bill.status === "aberto" && bill.paidTransactionId === null;
}

// -------------------------------------------------------------------- dates

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoParts(isoDate: string): [number, number, number] | null {
  const match = ISO_DATE_RE.exec(isoDate);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return [year, month, day];
}

function formatIsoParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(
    day,
  ).padStart(2, "0")}`;
}

/**
 * Adds one calendar month to a `YYYY-MM-DD` date, clamping the day to the last
 * day of the target month (31/01 → 28/02 or 29/02 on leap years). Throws on an
 * invalid date — callers only pass validated `IsoDate` values.
 */
export function addOneMonthClamped(isoDate: string): string {
  const parts = parseIsoParts(isoDate);
  if (!parts) throw new Error(`invalid ISO date: ${isoDate}`);
  const [year, month, day] = parts;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return formatIsoParts(nextYear, nextMonth, Math.min(day, lastDay));
}

/** Today's calendar day in America/Sao_Paulo (`YYYY-MM-DD`). */
export function todayIsoDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

// ---------------------------------------------------------------- recurrence

const BILL_MONTH_SUFFIX_RE = /-(\d{4})-(0[1-9]|1[0-2])$/;

/** Strips a trailing `-YYYY-MM` suffix from an occurrence id. */
export function billBaseId(billId: string): string {
  return billId.replace(BILL_MONTH_SUFFIX_RE, "");
}

/**
 * Next occurrence of a `monthly` bill with a `due_on`: copy with a fresh
 * deterministic id `<base>-<YYYY-MM>`, `due_on` + 1 month, status `aberto` and
 * no paid transaction. Returns `null` when the bill is not recurring or has no
 * due date.
 */
export function nextOccurrenceBill(bill: Bill): Bill | null {
  if (bill.recurrence !== "monthly" || bill.dueOn === null) return null;
  const nextDueOn = addOneMonthClamped(bill.dueOn);
  const month = nextDueOn.slice(0, 7);
  const nextId = `${billBaseId(bill.id)}-${month}`;
  return {
    ...bill,
    id: nextId,
    dueOn: nextDueOn,
    status: "aberto",
    paidTransactionId: null,
  };
}

// ------------------------------------------------------------------ payment

const PAYABLE_STATUS = "aberto";

/** `YYYY-MM` used as the bill's competence in `external_hash`. */
export function billCompetenceMonth(
  bill: Pick<Bill, "dueOn">,
  occurredOn: string,
): string {
  return (bill.dueOn ?? occurredOn).slice(0, 7);
}

/** Deterministic idempotency hash for a bill payment (`bill:<id>:<YYYY-MM>`). */
export function billPaymentExternalHash(billId: string, competence: string): string {
  return `bill:${billId}:${competence}`;
}

export interface PayBillInput {
  accountId: string;
  occurredOn: string;
  amountCents?: number | null;
  categoryId?: string | null;
}

export interface ResolvedPaymentTransaction {
  occurredOn: string;
  accountId: string;
  direction: "in" | "out";
  amountCents: number;
  categoryId: string | null;
  description: string;
  detail: string | null;
  externalHash: string;
}

export type PayBillResolution =
  | {
      ok: true;
      billStatus: "pago" | "recebido";
      transaction: ResolvedPaymentTransaction;
      nextBill: Bill | null;
    }
  | { ok: false; message: string; fieldErrors?: Record<string, string> };

/**
 * Validates a payment against the current bill row and derives the ledger
 * transaction + next recurring occurrence. Pure: the action only persists.
 */
export function resolveBillPayment(bill: Bill, input: PayBillInput): PayBillResolution {
  if (bill.paidTransactionId !== null) {
    return {
      ok: false,
      message: "Esta conta já foi paga: o lançamento vinculado já existe.",
    };
  }
  if (bill.status !== PAYABLE_STATUS) {
    return {
      ok: false,
      message: `Conta em status "${bill.status}" não pode ser ${payVerb(
        bill.kind,
      ).toLowerCase()} por aqui.`,
    };
  }

  if (!IsoDate.safeParse(input.occurredOn).success) {
    return {
      ok: false,
      message: "Informe uma data válida.",
      fieldErrors: { occurredOn: "Informe uma data válida." },
    };
  }

  const needsAmount = billNeedsAmount(bill);
  let amountCents: number | null;
  if (needsAmount) {
    if (input.amountCents === undefined || input.amountCents === null) {
      const message = "Informe o valor pago/recebido (conta estimada ou em faixa).";
      return { ok: false, message, fieldErrors: { amount: message } };
    }
    amountCents = input.amountCents;
  } else {
    amountCents = input.amountCents ?? bill.amountMinCents;
  }

  if (
    typeof amountCents !== "number" ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0
  ) {
    const message = "Informe um valor maior que zero.";
    return { ok: false, message, fieldErrors: { amount: message } };
  }

  const competence = billCompetenceMonth(bill, input.occurredOn);
  const transaction: ResolvedPaymentTransaction = {
    occurredOn: input.occurredOn,
    accountId: input.accountId,
    direction: directionForKind(bill.kind),
    amountCents,
    categoryId: input.categoryId ?? null,
    description: bill.description,
    detail: bill.id,
    externalHash: billPaymentExternalHash(bill.id, competence),
  };

  return {
    ok: true,
    billStatus: paidStatusForKind(bill.kind),
    transaction,
    nextBill: nextOccurrenceBill(bill),
  };
}

// --------------------------------------------------------------------- form

const PayBillInputSchema = z.object({
  billId: z.string().trim().min(1),
  accountId: z.uuid(),
  occurredOn: IsoDate,
  amountCents: z.number().int().min(1).nullish(),
  categoryId: z.uuid().nullish(),
});

export type ParsedPayBillInput = z.infer<typeof PayBillInputSchema>;

export interface PayBillActionState {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
}

export const INITIAL_PAY_BILL_ACTION_STATE: PayBillActionState = { ok: false };

export type ParsePayBillFormResult =
  | { success: true; data: ParsedPayBillInput }
  | { success: false; message: string; fieldErrors: Record<string, string> };

function readField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function blankToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Parses a pt-BR money input into integer cents (`"1.234,56"`, `"1234.56"`,
 * `"R$ 300,00"`, `"300"`). Returns `null` for invalid values.
 */
export function parsePayAmountInput(input: string): number | null {
  let value = input.trim().replace(/^R\$\s*/i, "");
  if (value.length === 0 || !/^[\d.,]+$/.test(value)) return null;

  const lastComma = value.lastIndexOf(",");
  const lastDot = value.lastIndexOf(".");
  if (lastComma > lastDot) {
    if ((value.match(/,/g) ?? []).length > 1) return null;
    value = value.replace(/\./g, "").replace(",", ".");
  } else if (lastDot > lastComma) {
    if ((value.match(/\./g) ?? []).length > 1) {
      if (!/^\d{1,3}(\.\d{3})+$/.test(value)) return null;
      value = value.replace(/\./g, "");
    } else if (/^\d{1,3}(\.\d{3})$/.test(value)) {
      value = value.replace(/\./g, "");
    }
  }
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;

  const [whole = "0", frac = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return cents;
}

/**
 * Converts the pay/receive form into a validated `PayBillInput`. `amount` is
 * optional: fixed exact bills may omit it (the resolver falls back to the bill
 * amount); for estimate/range bills the resolver demands a value.
 */
export function parsePayBillForm(formData: FormData): ParsePayBillFormResult {
  const fieldErrors: Record<string, string> = {};

  const rawAmount = readField(formData, "amount").trim();
  let amountCents: number | null = null;
  if (rawAmount.length > 0) {
    amountCents = parsePayAmountInput(rawAmount);
    if (amountCents === null) {
      fieldErrors.amount = "Valor inválido. Use, por exemplo, 1.234,56.";
    }
  }

  const parsed = PayBillInputSchema.safeParse({
    billId: readField(formData, "billId").trim(),
    accountId: readField(formData, "accountId").trim(),
    occurredOn: readField(formData, "occurredOn").trim(),
    amountCents,
    categoryId: blankToNull(readField(formData, "categoryId")),
  });

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key !== "string") continue;
      if (fieldErrors[key]) continue;
      fieldErrors[key] =
        key === "billId"
          ? "Conta inválida."
          : key === "accountId"
            ? "Selecione uma conta."
            : key === "occurredOn"
              ? "Informe uma data válida."
              : key === "categoryId"
                ? "Categoria inválida."
                : "Campo inválido.";
    }
  }

  if (!parsed.success || Object.keys(fieldErrors).length > 0) {
    return { success: false, message: "Revise os campos destacados.", fieldErrors };
  }

  return { success: true, data: parsed.data };
}

// -------------------------------------------------------------------- flash

export interface PayFlash {
  paidBillId: string;
  nextBillId?: string;
  nextDueOn?: string;
}

const PayFlashSchema = z.object({
  pago: z.string().trim().min(1),
});

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Reads the post-redirect flash (`?pago=<bill>&prox=<id>&proxVenc=<iso>`). */
export function parsePayFlash(
  params: Record<string, string | string[] | undefined>,
): PayFlash | null {
  const parsed = PayFlashSchema.safeParse({
    pago: firstParam(params.pago)?.trim(),
  });
  if (!parsed.success) return null;

  const prox = firstParam(params.prox)?.trim();
  const proxVenc = firstParam(params.proxVenc)?.trim();
  const validVenc =
    proxVenc && IsoDate.safeParse(proxVenc).success ? proxVenc : undefined;

  return {
    paidBillId: parsed.data.pago,
    ...(prox ? { nextBillId: prox } : {}),
    ...(validVenc ? { nextDueOn: validVenc } : {}),
  };
}
