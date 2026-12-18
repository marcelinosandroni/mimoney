import { z } from "zod";

/**
 * Shared zod schemas for the MiMoney domain layer (`lib/domain/*`).
 *
 * Money is ALWAYS integer cents (BRL minor units) — bigint in Postgres, `number`
 * safe integer here. Floats such as `12.34` are rejected on purpose: BRL amounts
 * are converted to cents at the parsing boundary (see `bills.ts`).
 *
 * Field names mirror `supabase/migrations/*` columns in camelCase:
 *   amount_min_cents -> amountMinCents, due_on -> dueOn, ...
 */

// ------------------------------------------------------------------ primitives

/** Non-negative integer cents (0 allowed: empty balance / zeroed bill). */
export const MoneyCents = z.number().int().min(0);
export type MoneyCents = z.infer<typeof MoneyCents>;

/** Strictly positive integer cents (`amount_cents > 0` for transactions/transfers). */
export const PositiveMoneyCents = z.number().int().min(1);
export type PositiveMoneyCents = z.infer<typeof PositiveMoneyCents>;

/** Ledger direction: money in or money out. */
export const Direction = z.enum(["in", "out"]);
export type Direction = z.infer<typeof Direction>;

/** Calendar date in `YYYY-MM-DD` (America/Sao_Paulo calendar, no time part). */
export const IsoDate = z.iso.date();
export type IsoDate = z.infer<typeof IsoDate>;

/** Non-empty trimmed text identifier. */
export const Id = z.string().min(1);
export type Id = z.infer<typeof Id>;

/** Name / description that must not be blank. */
export const Label = z.string().refine((v) => v.trim().length > 0, {
  message: "must not be blank",
});
export type Label = z.infer<typeof Label>;

// -------------------------------------------------------------------- accounts

export const AccountKind = z.enum(["cash", "bank", "liquidity", "card"]);
export type AccountKind = z.infer<typeof AccountKind>;

export const Account = z.object({
  id: Id,
  name: Label,
  kind: AccountKind,
  institution: z.string().nullish(),
  cardMask: z.string().nullish(),
  usable: z.boolean().default(true),
  outsideBalance: z.boolean().default(false),
  openingCents: MoneyCents.default(0),
  isActive: z.boolean().default(true),
  note: z.string().nullish(),
});
export type Account = z.infer<typeof Account>;

// ------------------------------------------------------------------ categories

export const Category = z.object({
  id: Id,
  name: Label,
  direction: Direction,
  color: z.string().nullish(),
  isActive: z.boolean().default(true),
});
export type Category = z.infer<typeof Category>;

// ---------------------------------------------------------------- transactions

export const TransactionSource = z.enum(["manual", "csv_import", "payroll", "system"]);
export type TransactionSource = z.infer<typeof TransactionSource>;

export const TransactionInput = z
  .object({
    occurredOn: IsoDate,
    accountId: Id,
    direction: Direction,
    amountCents: PositiveMoneyCents,
    categoryId: Id.nullish(),
    description: Label,
    detail: z.string().nullish(),
    source: TransactionSource.default("manual"),
    /** Set when this row is the refund leg of a purchase (pairing). */
    refundOfId: Id.nullish(),
    /** Refund legs are never counted as income (rule §3.1). */
    isRefund: z.boolean().default(false),
    /** Set on the two legs of an internal transfer (neutral in realized). */
    transferId: Id.nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.isRefund && value.transferId) {
      ctx.addIssue({
        code: "custom",
        path: ["isRefund"],
        message: "transfer legs cannot be refunds",
      });
    }
  });
export type TransactionInput = z.infer<typeof TransactionInput>;

// ----------------------------------------------------------------------- bills

export const BillKind = z.enum(["pagar", "receber"]);
export type BillKind = z.infer<typeof BillKind>;

export const BillPrecision = z.enum(["exact", "estimate", "range"]);
export type BillPrecision = z.infer<typeof BillPrecision>;

export const BillStatus = z.enum([
  "aberto",
  "pago",
  "recebido",
  "condicional",
  "retido",
  "zerado",
  "a_renegociar",
]);
export type BillStatus = z.infer<typeof BillStatus>;

export const BillRecurrence = z.enum(["monthly", "none"]);
export type BillRecurrence = z.infer<typeof BillRecurrence>;

/** Priority is constrained to 1..3 (`bills.priority` check). */
export const BillPriority = z.number().int().min(1).max(3);
export type BillPriority = z.infer<typeof BillPriority>;

export const Bill = z
  .object({
    id: Id,
    kind: BillKind,
    description: Label,
    amountMinCents: MoneyCents,
    amountMaxCents: MoneyCents,
    precision: BillPrecision,
    dueOn: IsoDate.nullable().default(null),
    status: BillStatus.default("aberto"),
    recurrence: BillRecurrence.default("none"),
    source: z.string().nullish(),
    note: z.string().nullish(),
    priority: BillPriority.default(2),
    paidTransactionId: Id.nullable().default(null),
  })
  .refine((bill) => bill.amountMaxCents >= bill.amountMinCents, {
    path: ["amountMaxCents"],
    message: "amountMaxCents must be >= amountMinCents",
  });
export type Bill = z.infer<typeof Bill>;

// ------------------------------------------------------------------- transfers

export const TransferKind = z.enum(["cdb_apply", "cdb_redeem", "internal"]);
export type TransferKind = z.infer<typeof TransferKind>;

export const TransferInput = z
  .object({
    occurredOn: IsoDate,
    fromAccountId: Id,
    toAccountId: Id,
    amountCents: PositiveMoneyCents,
    kind: TransferKind.default("internal"),
    note: z.string().nullish(),
  })
  .refine((value) => value.fromAccountId !== value.toAccountId, {
    path: ["toAccountId"],
    message: "transfer legs must use different accounts",
  });
export type TransferInput = z.infer<typeof TransferInput>;

// --------------------------------------------------------------------- payroll

/**
 * Scalar inputs for the net-salary computation (mirrors `payroll_settings`
 * columns). INSS/IRRF bracket tables are owned by `lib/domain/payroll.ts`.
 */
export const PayrollInput = z.object({
  /** Competence month (`YYYY-MM-01` when provided). */
  competence: IsoDate.optional(),
  grossCents: PositiveMoneyCents,
  valeCents: MoneyCents.default(0),
  healthCents: MoneyCents.default(0),
  dentalCents: MoneyCents.default(0),
  otherDeductionsCents: MoneyCents.default(0),
  dependents: z.number().int().min(0).max(20).default(0),
  /** Use the simplified monthly deduction instead of itemized deductions. */
  useSimplifiedDeduction: z.boolean().default(false),
});
export type PayrollInput = z.infer<typeof PayrollInput>;
