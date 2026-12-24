/**
 * MCP write tools for bills/refunds (TASK-4.3 — plan §6.1 / §8).
 *
 * Three write tools built on `buildWriteTool` (TASK-4.1), so every call gets
 * scope check, mandatory `idempotency_key`, optional `dry_run` and the audit
 * dispatcher wrapper for free:
 *
 *   - upsert_bill     creates or updates a bill (`bills`), validating range
 *                     coherence (min <= max; exact => min === max) and keeping
 *                     `paid_transaction_id` on updates;
 *   - mark_bill_paid  pays/receives an open bill: ONE ledger transaction
 *                     (direction out for pagar / in for receber) with the
 *                     deterministic `external_hash = bill:<id>:<YYYY-MM>`
 *                     (competence from due_on or paid_on), links
 *                     `bills.paid_transaction_id`, refuses an already paid
 *                     bill, and creates the next monthly occurrence (same
 *                     rules as TASK-6.2, reused from `app/contas/_lib/pay`);
 *   - link_refund     pairs a refund entry (`is_refund`, direction in) with a
 *                     purchase (`out`, non-refund) setting
 *                     `transactions.refund_of_id`, validating amounts
 *                     (refund <= purchase), ownership, same ledger and no
 *                     cycles. Realized totals start treating the pair via
 *                     `refunds.ts` automatically (pure domain).
 *
 * Persistence is injected through `BillWriteSource` (Supabase service_role in
 * production via `write-bills-source.ts`; in-memory in unit tests). No
 * business rule is re-implemented here beyond orchestration.
 */

import { randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  billPaymentExternalHash,
  directionForKind,
  paidStatusForKind,
  resolveBillPayment,
} from "@/app/contas/_lib/pay";
import { isPurchaseFullyRefunded } from "@/lib/domain/refunds";
import {
  type AccountKind,
  Bill,
  BillPrecision,
  BillRecurrence,
  BillStatus,
} from "@/lib/domain/schemas";
import type { IdempotencyStore } from "../idempotency";
import type { ToolContext, ToolDefinition } from "../registry";
import { buildWriteTool, type WriteBodyContext } from "../write";

// -------------------------------------------------------------------- source

export interface WriteAccount {
  id: string;
  name: string;
  kind: AccountKind;
  usable: boolean;
  outsideBalance: boolean;
  isActive: boolean;
}

export interface WriteTransaction {
  id: string;
  occurredOn: string;
  accountId: string;
  direction: "in" | "out";
  amountCents: number;
  categoryId: string | null;
  description: string;
  detail: string | null;
  isRefund: boolean;
  refundOfId: string | null;
  transferId: string | null;
  externalHash: string | null;
  source: string | null;
}

export interface NewTransactionInput {
  occurredOn: string;
  accountId: string;
  direction: "in" | "out";
  amountCents: number;
  categoryId: string | null;
  description: string;
  detail: string | null;
  externalHash: string;
}

export interface BillWriteSource {
  accounts(ownerId: string): Promise<WriteAccount[]>;
  getBill(ownerId: string, billId: string): Promise<Bill | null>;
  insertBill(ownerId: string, bill: Bill): Promise<void>;
  updateBill(ownerId: string, bill: Bill): Promise<void>;
  /** Deterministic id (<base>-<YYYY-MM>) insert; existing row is left untouched. */
  insertBillIfAbsent(ownerId: string, bill: Bill): Promise<void>;
  getTransactions(ownerId: string): Promise<WriteTransaction[]>;
  /**
   * Inserts a ledger row with a unique `external_hash`. A duplicate hash is
   * NOT an error: returns the existing row id with `alreadyExisted: true`.
   */
  insertTransactionIdempotent(
    ownerId: string,
    transaction: NewTransactionInput,
  ): Promise<{ id: string; alreadyExisted: boolean }>;
  deleteTransaction(ownerId: string, transactionId: string): Promise<void>;
  /** Sets status + paid_transaction_id ONLY while paid_transaction_id is null. */
  linkBillPayment(
    ownerId: string,
    billId: string,
    status: BillStatus,
    transactionId: string,
  ): Promise<boolean>;
  linkRefund(ownerId: string, refundId: string, purchaseId: string): Promise<void>;
  /** Deletes the bill row scoped by owner; false when nothing matched. */
  deleteBill(ownerId: string, billId: string): Promise<boolean>;
}

export interface BillWriteToolOptions {
  /** Injected idempotency store (unit tests); defaults to the Supabase store. */
  store?: IdempotencyStore;
}

// ------------------------------------------------------------------- helpers

function ok(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function billView(bill: Bill): Record<string, unknown> {
  return {
    id: bill.id,
    kind: bill.kind,
    description: bill.description,
    amountMinCents: bill.amountMinCents,
    amountMaxCents: bill.amountMaxCents,
    precision: bill.precision,
    dueOn: bill.dueOn,
    status: bill.status,
    recurrence: bill.recurrence,
    source: bill.source ?? null,
    note: bill.note ?? null,
    priority: bill.priority,
    paidTransactionId: bill.paidTransactionId,
  };
}

function transactionView(row: WriteTransaction): Record<string, unknown> {
  return {
    id: row.id,
    occurredOn: row.occurredOn,
    accountId: row.accountId,
    direction: row.direction,
    amountCents: row.amountCents,
    categoryId: row.categoryId,
    description: row.description,
    detail: row.detail,
    isRefund: row.isRefund,
    refundOfId: row.refundOfId,
    transferId: row.transferId,
    externalHash: row.externalHash,
    source: row.source,
  };
}

/**
 * Payment account: explicit `account_id` when given (must exist and be
 * active), otherwise the single active usable cash account of the owner.
 */
async function resolvePaymentAccount(
  source: BillWriteSource,
  ownerId: string,
  accountId: string | undefined,
): Promise<{ ok: true; account: WriteAccount } | { ok: false; message: string }> {
  const accounts = await source.accounts(ownerId);
  if (accountId) {
    const found = accounts.find((account) => account.id === accountId);
    if (!found) return { ok: false, message: "Conta não encontrada." };
    if (!found.isActive) return { ok: false, message: "Conta inativa." };
    return { ok: true, account: found };
  }
  const cash = accounts.filter(
    (account) =>
      account.isActive &&
      account.kind === "cash" &&
      account.usable &&
      !account.outsideBalance,
  );
  if (cash.length === 1) return { ok: true, account: cash[0] as WriteAccount };
  if (cash.length === 0) {
    return {
      ok: false,
      message: "account_id obrigatório: nenhuma conta de caixa padrão encontrada.",
    };
  }
  return {
    ok: false,
    message: "account_id obrigatório: há mais de uma conta de caixa disponível.",
  };
}

// ------------------------------------------------------------------ upsert_bill

const UpsertBillInput = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Id da conta (texto). Omitido = cria uma nova conta com id gerado."),
    kind: z.enum(["pagar", "receber"]).describe("pagar = saída; receber = entrada."),
    description: z.string().trim().min(1).max(500).describe("Descrição da conta/dívida."),
    amount_min_cents: z
      .number()
      .int()
      .min(0)
      .describe("Valor mínimo em centavos (obrigatório; <= amount_max_cents)."),
    amount_max_cents: z
      .number()
      .int()
      .min(0)
      .describe("Valor máximo em centavos; igual ao mínimo quando precision=exact."),
    precision: BillPrecision.describe("exact (min=max), estimate ou range."),
    due_on: z.iso
      .date()
      .nullable()
      .optional()
      .describe("Vencimento YYYY-MM-DD; null/omitido = sem data."),
    status: BillStatus.describe(
      "aberto, pago, recebido, condicional, retido, zerado, a_renegociar.",
    ),
    recurrence: BillRecurrence.describe("monthly ou none."),
    source: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .optional()
      .describe("Origem opcional (ex.: 'manual', 'contas.csv')."),
    note: z
      .string()
      .trim()
      .max(2_000)
      .nullable()
      .optional()
      .describe("Observação opcional."),
    priority: z.number().int().min(1).max(3).describe("Prioridade 1..3."),
  })
  .strict();

function coherenceError(input: {
  amountMinCents: number;
  amountMaxCents: number;
  precision: Bill["precision"];
}): string | null {
  if (input.amountMaxCents < input.amountMinCents) {
    return `amount_max_cents (${input.amountMaxCents}) deve ser >= amount_min_cents (${input.amountMinCents})`;
  }
  if (input.precision === "exact" && input.amountMaxCents !== input.amountMinCents) {
    return `precision 'exact' exige amount_min_cents == amount_max_cents (recebido ${input.amountMinCents} != ${input.amountMaxCents})`;
  }
  return null;
}

function buildUpsertBill(
  source: BillWriteSource,
  options: BillWriteToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "upsert_bill",
    title: "Criar ou atualizar conta/dívida",
    description:
      "Cria ou atualiza uma conta/dívida na tabela bills (espelho de contas.csv). Com id existente atualiza (preserva paid_transaction_id); sem id cria uma nova. Valida coerência: amount_min_cents <= amount_max_cents e precision='exact' exige min == max. Campos em centavos; due_on em YYYY-MM-DD. Exige token scope write, idempotency_key e aceita dry_run.",
    schema: UpsertBillInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const coherence = coherenceError({
        amountMinCents: args.amount_min_cents,
        amountMaxCents: args.amount_max_cents,
        precision: args.precision,
      });
      if (coherence) return fail(`upsert_bill inválido: ${coherence}`);

      const existing = args.id ? await source.getBill(context.ownerId, args.id) : null;
      const bill = Bill.parse({
        id: args.id ?? `bill-${randomUUID()}`,
        kind: args.kind,
        description: args.description,
        amountMinCents: args.amount_min_cents,
        amountMaxCents: args.amount_max_cents,
        precision: args.precision,
        dueOn: args.due_on ?? null,
        status: args.status,
        recurrence: args.recurrence,
        source: args.source ?? null,
        note: args.note ?? null,
        priority: args.priority,
        paidTransactionId: existing ? existing.paidTransactionId : null,
      });

      const payload = {
        dryRun: context.dryRun,
        created: existing === null,
        updated: existing !== null,
        bill: billView(bill),
      };
      if (context.dryRun) return ok(payload);

      try {
        if (existing) {
          await source.updateBill(context.ownerId, bill);
        } else {
          await source.insertBill(context.ownerId, bill);
        }
      } catch (error) {
        return fail(`upsert_bill falhou: ${errorMessage(error)}`);
      }
      return ok(payload);
    },
  });
}

// --------------------------------------------------------------- mark_bill_paid

const MarkBillPaidInput = z
  .object({
    bill_id: z.string().trim().min(1).describe("Id da conta na tabela bills."),
    paid_on: z.iso.date().describe("Data do pagamento/recebimento (YYYY-MM-DD)."),
    account_id: z
      .uuid()
      .optional()
      .describe(
        "Conta de onde saiu (pagar) / para onde entrou (receber). Padrão: única conta de caixa ativa.",
      ),
    amount_cents: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "Valor efetivo em centavos; obrigatório quando a conta é estimate/range (ou min != max).",
      ),
    category_id: z.uuid().optional().describe("Categoria opcional do lançamento."),
  })
  .strict();

function buildMarkBillPaid(
  source: BillWriteSource,
  options: BillWriteToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "mark_bill_paid",
    title: "Pagar/receber conta",
    description:
      "Marca uma conta aberta como paga (pagar → status 'pago', transação out) ou recebida (receber → status 'recebido', transação in). Cria UMA transação com external_hash determinístico bill:<id>:<YYYY-MM> (competência pelo due_on ou paid_on), liga bills.paid_transaction_id e recusa conta já paga/status não aberto. Conta estimate/range exige amount_cents. Se recurrence='monthly' com due_on, cria a próxima ocorrência aberta (<base>-<YYYY-MM>, vencimento +1 mês). Exige scope write, idempotency_key e aceita dry_run.",
    schema: MarkBillPaidInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const bill = await source.getBill(context.ownerId, args.bill_id);
      if (!bill) return fail("Conta não encontrada.");

      const accountResolution = await resolvePaymentAccount(
        source,
        context.ownerId,
        args.account_id,
      );
      if (!accountResolution.ok) return fail(accountResolution.message);

      const resolution = resolveBillPayment(bill, {
        accountId: accountResolution.account.id,
        occurredOn: args.paid_on,
        amountCents: args.amount_cents ?? null,
        categoryId: args.category_id ?? null,
      });
      if (!resolution.ok) return fail(resolution.message);

      const { transaction, billStatus, nextBill } = resolution;
      // Defense in depth: the deterministic hash keeps retries from duplicating.
      const expectedHash = billPaymentExternalHash(
        bill.id,
        (bill.dueOn ?? args.paid_on).slice(0, 7),
      );
      const direction = directionForKind(bill.kind);
      const expectedStatus = paidStatusForKind(bill.kind);
      if (transaction.externalHash !== expectedHash) {
        return fail(
          `mark_bill_paid inconsistente: external_hash '${transaction.externalHash}' != '${expectedHash}'`,
        );
      }

      if (context.dryRun) {
        return ok({
          dryRun: true,
          billId: bill.id,
          status: billStatus,
          transaction: {
            id: null,
            ...transaction,
          },
          nextBill: nextBill ? billView(nextBill) : null,
        });
      }

      try {
        // 1. Insert the ledger row; a duplicate hash reuses the existing row.
        const inserted = await source.insertTransactionIdempotent(context.ownerId, {
          occurredOn: transaction.occurredOn,
          accountId: transaction.accountId,
          direction,
          amountCents: transaction.amountCents,
          categoryId: transaction.categoryId,
          description: transaction.description,
          detail: transaction.detail,
          externalHash: transaction.externalHash,
        });

        // 2. Link the bill only if still unpaid (race guard).
        const linked = await source.linkBillPayment(
          context.ownerId,
          bill.id,
          expectedStatus,
          inserted.id,
        );
        if (!linked) {
          if (!inserted.alreadyExisted) {
            await source.deleteTransaction(context.ownerId, inserted.id);
          }
          return fail("Esta conta já foi paga: o lançamento vinculado já existe.");
        }

        // 3. Recurring monthly → next occurrence (deterministic id, no dupes).
        if (nextBill) {
          try {
            await source.insertBillIfAbsent(context.ownerId, nextBill);
          } catch (nextError) {
            // Payment already landed; never roll it back over the recurrence.
            console.error(
              `[mcp] mark_bill_paid next occurrence failed for ${bill.id}: ${errorMessage(
                nextError,
              )}`,
            );
          }
        }

        return ok({
          dryRun: false,
          billId: bill.id,
          status: billStatus,
          transaction: {
            id: inserted.id,
            occurredOn: transaction.occurredOn,
            accountId: transaction.accountId,
            direction,
            amountCents: transaction.amountCents,
            categoryId: transaction.categoryId,
            description: transaction.description,
            detail: transaction.detail,
            externalHash: transaction.externalHash,
            alreadyExisted: inserted.alreadyExisted,
          },
          nextBill: nextBill ? billView(nextBill) : null,
        });
      } catch (error) {
        return fail(`mark_bill_paid falhou: ${errorMessage(error)}`);
      }
    },
  });
}

// ------------------------------------------------------------------ link_refund

const LinkRefundInput = z
  .object({
    refund_id: z
      .uuid()
      .describe("Id da transação de estorno (is_refund=true, direction='in')."),
    purchase_id: z
      .uuid()
      .describe("Id da compra a anular/parear (direction='out', não-estorno)."),
  })
  .strict();

/** Walks the `refundOfId` chain of `start` looking for `targetId` (cycle check). */
function chainReaches(
  rows: readonly WriteTransaction[],
  start: WriteTransaction,
  targetId: string,
): boolean {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visited = new Set<string>();
  let cursor: WriteTransaction | undefined = start;
  while (cursor?.refundOfId && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.refundOfId === targetId) return true;
    cursor = byId.get(cursor.refundOfId);
  }
  return false;
}

function buildLinkRefund(
  source: BillWriteSource,
  options: BillWriteToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "link_refund",
    title: "Parear estorno com compra",
    description:
      "Pareia um estorno (transação is_refund=true e direction='in') com a compra que ele anula (direction='out', não-estorno, não-transferência) gravando transactions.refund_of_id. Valida que ambas são do mesmo dono/ledger, que o estorno é entrada e a compra saída, que refund <= purchase (estorno parcial permitido, integral anula a saída), que o estorno não está pareado com outra compra e que o vínculo não cria ciclo. O realizado (get_realized/refunds.ts) passa a descontar o estorno da saída. Exige scope write, idempotency_key e aceita dry_run.",
    schema: LinkRefundInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const rows = await source.getTransactions(context.ownerId);
      const refund = rows.find((row) => row.id === args.refund_id);
      const purchase = rows.find((row) => row.id === args.purchase_id);
      if (!refund) return fail("Estorno não encontrado.");
      if (!purchase) return fail("Compra não encontrada.");
      if (args.refund_id === args.purchase_id) {
        return fail("refund_id e purchase_id devem ser transações diferentes.");
      }

      if (refund.isRefund !== true || refund.direction !== "in") {
        return fail("refund_id não é um estorno: exige is_refund=true e direction='in'.");
      }
      if (refund.transferId !== null) {
        return fail("Perna de transferência não pode ser estorno.");
      }
      if (purchase.isRefund === true || purchase.direction !== "out") {
        return fail(
          "purchase_id não é uma compra: exige direction='out' e is_refund=false.",
        );
      }
      if (purchase.transferId !== null) {
        return fail("Perna de transferência não pode ser pareada como compra.");
      }
      if (refund.amountCents > purchase.amountCents) {
        return fail(
          `Estorno (${refund.amountCents}) maior que a compra (${purchase.amountCents}); refine o valor ou escolha outra compra.`,
        );
      }
      if (refund.refundOfId !== null && refund.refundOfId !== purchase.id) {
        return fail(
          `Estorno já pareado com outro lançamento (${refund.refundOfId}); refine o vínculo antes.`,
        );
      }
      if (chainReaches(rows, purchase, refund.id)) {
        return fail(
          "Vínculo cria ciclo de estorno (a compra já aponta para este estorno).",
        );
      }

      const alreadyLinked = refund.refundOfId === purchase.id;
      const kind = isPurchaseFullyRefunded(purchase.amountCents, refund.amountCents)
        ? "full"
        : "partial";
      const linkedRefund: WriteTransaction = {
        ...refund,
        refundOfId: purchase.id,
      };

      const payload = {
        dryRun: context.dryRun,
        alreadyLinked,
        refundId: refund.id,
        purchaseId: purchase.id,
        refundCents: refund.amountCents,
        purchaseCents: purchase.amountCents,
        kind,
        refund: transactionView(linkedRefund),
        purchase: transactionView(purchase),
      };

      if (context.dryRun || alreadyLinked) return ok(payload);

      try {
        await source.linkRefund(context.ownerId, refund.id, purchase.id);
      } catch (error) {
        return fail(`link_refund falhou: ${errorMessage(error)}`);
      }
      return ok(payload);
    },
  });
}

// ------------------------------------------------------------------ delete_bill

const DeleteBillInput = z.object({
  bill_id: z.string().trim().min(1).describe("Id da conta/dívida na tabela bills."),
});

function buildDeleteBill(
  source: BillWriteSource,
  options: BillWriteToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "delete_bill",
    title: "Excluir conta/dívida",
    description:
      "Exclui uma conta/dívida (tabela bills) do dono. Recusa com erro claro quando a conta está PAGA (paid_transaction_id preenchido ou lançamento com external_hash bill:<id>:<YYYY-MM>): desfaça o pagamento antes de excluir — nunca apaga histórico financeiro vinculado. Conta sem pagamento é removida e some de list_bills. Exige token scope write, idempotency_key (retry com a mesma chave não exclui duas vezes) e aceita dry_run=true (valida e devolve a prévia sem excluir). Retorna { deleted: true, id, bill }.",
    schema: DeleteBillInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const bill = await source.getBill(context.ownerId, args.bill_id);
      if (!bill) return fail("Conta não encontrada.");

      // A paid bill carries a linked ledger row (mark_bill_paid writes
      // external_hash = bill:<id>:<YYYY-MM> and sets paid_transaction_id).
      // Deleting the bill would orphan that payment, so block with a clear
      // message instead.
      const paymentPrefix = `bill:${bill.id}:`;
      const rows = await source.getTransactions(context.ownerId);
      const payments = rows.filter(
        (row) =>
          row.id === bill.paidTransactionId ||
          (row.externalHash?.startsWith(paymentPrefix) ?? false),
      );
      if (bill.paidTransactionId !== null || payments.length > 0) {
        const refs = payments.map((row) => row.id).join(", ");
        return fail(
          `Não é possível excluir a conta ${bill.id}: ela está paga e possui lançamento vinculado${
            refs ? ` (${refs})` : ""
          }. Desfaça o pagamento/lançamento antes de excluir a conta.`,
        );
      }

      const payload = {
        dryRun: context.dryRun,
        action: "delete",
        deleted: false,
        id: bill.id,
        bill: billView(bill),
      };
      if (context.dryRun) return ok(payload);

      try {
        const deleted = await source.deleteBill(context.ownerId, bill.id);
        if (!deleted) return fail("Conta não encontrada.");
      } catch (error) {
        return fail(`delete_bill falhou: ${errorMessage(error)}`);
      }
      return ok({ ...payload, dryRun: false, deleted: true });
    },
  });
}

// ----------------------------------------------------------------- tool builder

export function buildWriteBillTools(
  source: BillWriteSource,
  options: BillWriteToolOptions = {},
): ToolDefinition[] {
  return [
    buildUpsertBill(source, options),
    buildMarkBillPaid(source, options),
    buildLinkRefund(source, options),
    buildDeleteBill(source, options),
  ];
}

/** Re-export for the registry lazy source typing. */
export type { ToolContext };
