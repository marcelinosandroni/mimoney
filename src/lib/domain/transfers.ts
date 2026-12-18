import { randomUUID } from "node:crypto";
import { z } from "zod";

/**
 * Domain rules for internal transfers (plan §3 rule 11 and §4.1 `transfers`).
 *
 * A transfer is an atomic pair of transaction legs:
 *   - one `out` leg on fromAccountId
 *   - one `in` leg on toAccountId
 *   - same amount, same date, same transferId, never a refund, no category
 *
 * Because both legs have `transferId` set, the realized totals ignore them
 * (rule §3.12 / §3.13): moving money between own accounts is never income nor
 * expense, and the total patrimony does not change — only its distribution.
 *
 * Pure domain: no I/O, no Supabase, no `next/*`. Persistence receives the
 * returned `transfer` header plus the two `legs` and writes them atomically.
 */

export const TRANSFER_KINDS = ["cdb_apply", "cdb_redeem", "internal"] as const;
export type TransferKind = (typeof TRANSFER_KINDS)[number];

export const ACCOUNT_KINDS = ["cash", "bank", "liquidity", "card"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SAFE_CENTS = Number.MAX_SAFE_INTEGER;

function isRealIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** An account as needed to validate a transfer (existing and active). */
export const transferAccountSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(ACCOUNT_KINDS),
    isActive: z.boolean(),
  })
  .passthrough();
export type TransferAccount = z.infer<typeof transferAccountSchema>;

const amountCentsSchema = z
  .number()
  .int("amountCents must be an integer number of cents")
  .positive("amountCents must be greater than zero")
  .refine((value) => Number.isSafeInteger(value) && value <= MAX_SAFE_CENTS, {
    message: "amountCents must be a safe integer",
  });

/** Input accepted by `createTransferPair`. Money always in integer cents. */
export const createTransferInputSchema = z
  .object({
    fromAccountId: z.string().trim().min(1),
    toAccountId: z.string().trim().min(1),
    amountCents: amountCentsSchema,
    date: z.string().refine(isRealIsoDate, {
      message: "date must be a real calendar date (YYYY-MM-DD)",
    }),
    description: z.string().trim().min(1).max(200).optional(),
    kind: z.enum(TRANSFER_KINDS).optional(),
    /** Optional stable id (tests, idempotent callers). Generated when omitted. */
    transferId: z.string().trim().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.fromAccountId === value.toAccountId) {
      ctx.addIssue({
        code: "custom",
        path: ["toAccountId"],
        message: "fromAccountId and toAccountId must be different accounts",
      });
    }
  });
export type CreateTransferInput = z.infer<typeof createTransferInputSchema>;

const transferLegSchema = z.object({
  transferId: z.string().min(1),
  accountId: z.string().min(1),
  direction: z.enum(["in", "out"]),
  amountCents: amountCentsSchema,
  occurredOn: z.string(),
  description: z.string().min(1),
  detail: z.string().nullable(),
  source: z.literal("system"),
  isRefund: z.literal(false),
  categoryId: z.literal(null),
});
export type TransferLeg = z.infer<typeof transferLegSchema>;

const transferHeaderSchema = z.object({
  id: z.string().min(1),
  fromAccountId: z.string().min(1),
  toAccountId: z.string().min(1),
  amountCents: amountCentsSchema,
  occurredOn: z.string(),
  kind: z.enum(TRANSFER_KINDS),
  note: z.string().nullable(),
});
export type TransferHeader = z.infer<typeof transferHeaderSchema>;

export interface TransferPair {
  transfer: TransferHeader;
  /** Tuple ordered `[out, in]`: out on fromAccountId, in on toAccountId. */
  legs: readonly [TransferLeg, TransferLeg];
}

/** Infers the transfer kind from the direction of the accounts involved. */
export function inferTransferKind(from: AccountKind, to: AccountKind): TransferKind {
  if (to === "liquidity" && from !== "liquidity") return "cdb_apply";
  if (from === "liquidity" && to !== "liquidity") return "cdb_redeem";
  return "internal";
}

/**
 * Validates the input and returns the transfer header plus its two legs ready
 * to be inserted. Throws `ZodError` when anything is invalid (non-integer or
 * non-positive amount, same account, unknown/inactive account, bad date).
 */
export function createTransferPair(
  input: CreateTransferInput | unknown,
  accounts: readonly TransferAccount[],
): TransferPair {
  const knownAccounts = z.array(transferAccountSchema).parse(accounts);
  const byId = new Map(knownAccounts.map((account) => [account.id, account]));

  const schema = createTransferInputSchema.superRefine((value, ctx) => {
    for (const [field, accountId] of [
      ["fromAccountId", value.fromAccountId],
      ["toAccountId", value.toAccountId],
    ] as const) {
      const account = byId.get(accountId);
      if (!account) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `account ${accountId} does not exist`,
        });
        continue;
      }
      if (!account.isActive) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `account ${accountId} is not active`,
        });
      }
    }
  });

  const parsed = schema.parse(input);
  const from = byId.get(parsed.fromAccountId);
  const to = byId.get(parsed.toAccountId);
  // Guaranteed by the schema above; narrow for TypeScript.
  if (!from || !to) throw new Error("transfer accounts missing after validation");

  const kind = parsed.kind ?? inferTransferKind(from.kind, to.kind);
  const transferId = parsed.transferId ?? randomUUID();
  const description = parsed.description ?? `Transfer: ${kind}`;
  const occurredOn = parsed.date;
  const amountCents = parsed.amountCents;

  const common = {
    transferId,
    amountCents,
    occurredOn,
    description,
    detail: parsed.description ?? null,
    source: "system" as const,
    isRefund: false as const,
    categoryId: null,
  };

  const outLeg: TransferLeg = { ...common, accountId: from.id, direction: "out" };
  const inLeg: TransferLeg = { ...common, accountId: to.id, direction: "in" };

  const transfer: TransferHeader = {
    id: transferId,
    fromAccountId: from.id,
    toAccountId: to.id,
    amountCents,
    occurredOn,
    kind,
    note: parsed.description ?? null,
  };

  return { transfer, legs: [outLeg, inLeg] };
}

/** Anything carrying a transfer link (camelCase domain or snake_case db row). */
export interface TransferLink {
  transferId?: string | null;
  transfer_id?: string | null;
}

/**
 * True when the transaction is a leg of an internal transfer. Realized
 * aggregates MUST exclude these rows from both entries and exits.
 */
export function isTransferLeg(transaction: TransferLink): boolean {
  return transaction.transferId != null || transaction.transfer_id != null;
}

/** Removes transfer legs before computing realized entries/exits/counts. */
export function withoutTransferLegs<T extends TransferLink>(
  transactions: readonly T[],
): T[] {
  return transactions.filter((transaction) => !isTransferLeg(transaction));
}

/** Signed cash-flow of a leg: `in` adds, `out` subtracts. */
export function signedLegCents(
  leg: Pick<TransferLeg, "direction" | "amountCents">,
): number {
  return leg.direction === "in" ? leg.amountCents : -leg.amountCents;
}

/**
 * Net patrimony change caused by a set of transfer legs. A valid pair always
 * returns 0 (money only moves between accounts).
 */
export function patrimonyDeltaCents(
  legs: readonly Pick<TransferLeg, "direction" | "amountCents">[],
): number {
  return legs.reduce((total, leg) => total + signedLegCents(leg), 0);
}

/**
 * Structural check of the pair: exactly two legs, opposite directions, same
 * amount/date/transferId, distinct accounts, non-refund, uncategorized.
 */
export function isValidTransferPair(legs: readonly TransferLeg[]): boolean {
  if (legs.length !== 2) return false;
  const [first, second] = legs;
  if (!first || !second) return false;
  const outLeg = legs.find((leg) => leg.direction === "out");
  const inLeg = legs.find((leg) => leg.direction === "in");
  if (!outLeg || !inLeg) return false;
  return (
    outLeg.transferId === inLeg.transferId &&
    outLeg.amountCents === inLeg.amountCents &&
    outLeg.occurredOn === inLeg.occurredOn &&
    outLeg.accountId !== inLeg.accountId &&
    legs.every(
      (leg) =>
        leg.isRefund === false && leg.categoryId === null && leg.source === "system",
    ) &&
    patrimonyDeltaCents(legs) === 0
  );
}
