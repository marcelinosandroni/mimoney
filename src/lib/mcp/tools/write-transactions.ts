/**
 * MCP write tools for transactions (TASK-4.2, plan §6.1).
 *
 * Thin layer over `lib/domain/schemas` + an injectable `TransactionWriteSource`:
 * every rule (money in integer cents, ISO date, direction, refund pairing) is
 * validated here with the shared zod schemas and the persistence boundary is
 * swapped for Supabase in production (`./write-transactions-source.ts`) and an
 * in-memory ledger in tests.
 *
 * Tools (scope `write`, wrapped by `buildWriteTool`):
 *   - create_transaction  (occurred_on, account_id, direction, amount_cents, ...)
 *   - update_transaction  (id + partial fields, coherent state re-validated)
 *   - delete_transaction  (id; transfer leg deletes the pair; bills/refunds block)
 *
 * `idempotency_key` (mandatory) and `dry_run` (optional) are added by
 * `buildWriteTool`; audit is written once per call by the registry dispatcher.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  Direction,
  Id,
  IsoDate,
  PositiveMoneyCents,
  TransactionInput,
  TransactionSource,
} from "@/lib/domain/schemas";
import type { IdempotencyStore } from "../idempotency";
import type { ToolDefinition } from "../registry";
import { buildWriteTool, type WriteBodyContext } from "../write";
import { formatBrl } from "./read";

// -------------------------------------------------------------------- source

export type TransactionDirection = "in" | "out";

/** Normalized transaction row (camelCase, integer cents). */
export interface StoredTransaction {
  id: string;
  occurredOn: string;
  accountId: string;
  categoryId: string | null;
  direction: TransactionDirection;
  amountCents: number;
  description: string;
  detail: string | null;
  source: string | null;
  externalHash: string | null;
  isRefund: boolean;
  refundOfId: string | null;
  transferId: string | null;
}

export interface NewTransactionValues {
  occurredOn: string;
  accountId: string;
  categoryId: string | null;
  direction: TransactionDirection;
  amountCents: number;
  description: string;
  detail: string | null;
  source: string;
  externalHash: string | null;
  isRefund: boolean;
  refundOfId: string | null;
}

export interface TransactionUpdatePatch {
  occurredOn?: string;
  accountId?: string;
  direction?: TransactionDirection;
  amountCents?: number;
  categoryId?: string | null;
  description?: string;
  detail?: string | null;
  isRefund?: boolean;
  refundOfId?: string | null;
}

/**
 * Persistence boundary for the write tools. Every method is scoped by
 * `ownerId` (the token owner) — no cross-tenant read/write is possible.
 */
export interface TransactionWriteSource {
  findAccount(ownerId: string, accountId: string): Promise<{ id: string } | null>;
  findCategory(
    ownerId: string,
    categoryId: string,
  ): Promise<{ id: string; direction: TransactionDirection } | null>;
  getTransaction(ownerId: string, id: string): Promise<StoredTransaction | null>;
  hasBillPaymentReference(ownerId: string, transactionId: string): Promise<boolean>;
  hasRefundDependents(ownerId: string, transactionId: string): Promise<boolean>;
  insertTransaction(
    ownerId: string,
    values: NewTransactionValues,
  ): Promise<StoredTransaction>;
  updateTransaction(
    ownerId: string,
    id: string,
    patch: TransactionUpdatePatch,
  ): Promise<StoredTransaction | null>;
  deleteTransaction(ownerId: string, id: string): Promise<boolean>;
  /** Deletes both legs + header of a transfer atomically (`delete_transfer`). */
  deleteTransfer(ownerId: string, transferId: string): Promise<boolean>;
}

export interface WriteTransactionToolOptions {
  /** Injected idempotency store (tests). Production uses the Supabase sink. */
  store?: IdempotencyStore;
}

// -------------------------------------------------------------------- helpers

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

/** DB enum `transaction_source` currently allows these four values only. */
const DOMAIN_SOURCES = TransactionSource.options;
function toDomainSource(value: string | null | undefined): TransactionInput["source"] {
  if (value && (DOMAIN_SOURCES as readonly string[]).includes(value)) {
    return value as TransactionInput["source"];
  }
  return "manual";
}

function transactionPayload(row: StoredTransaction): Record<string, unknown> {
  return {
    id: row.id,
    occurredOn: row.occurredOn,
    direction: row.direction,
    amountCents: row.amountCents,
    amountBrl: formatBrl(row.amountCents),
    accountId: row.accountId,
    categoryId: row.categoryId,
    description: row.description,
    detail: row.detail,
    source: row.source,
    externalHash: row.externalHash,
    isRefund: row.isRefund,
    refundOfId: row.refundOfId,
    transferId: row.transferId,
  };
}

/** Account + category must exist for the owner and agree on direction. */
async function validateReferences(
  source: TransactionWriteSource,
  ownerId: string,
  refs: { accountId: string; categoryId: string | null; direction: TransactionDirection },
): Promise<string | null> {
  const account = await source.findAccount(ownerId, refs.accountId);
  if (!account) return `Conta não encontrada: ${refs.accountId}`;
  if (refs.categoryId !== null) {
    const category = await source.findCategory(ownerId, refs.categoryId);
    if (!category) return `Categoria não encontrada: ${refs.categoryId}`;
    if (category.direction !== refs.direction) {
      return `Categoria ${refs.categoryId} é de ${category.direction}; incoerente com direction='${refs.direction}'`;
    }
  }
  return null;
}

/** Refund coherence (plan §3.1 / refunds.ts): refund is an `in` leg of a purchase. */
async function validateRefundLink(
  source: TransactionWriteSource,
  ownerId: string,
  refs: {
    transactionId?: string;
    isRefund: boolean;
    direction: TransactionDirection;
    refundOfId: string | null;
  },
): Promise<string | null> {
  if (refs.isRefund && refs.direction !== "in") {
    return "Estorno (is_refund=true) deve ser entrada: use direction='in'";
  }
  if (refs.refundOfId !== null) {
    if (!refs.isRefund) {
      return "refund_of_id exige is_refund=true";
    }
    if (refs.transactionId !== undefined && refs.refundOfId === refs.transactionId) {
      return "refund_of_id não pode apontar para o próprio lançamento";
    }
    const purchase = await source.getTransaction(ownerId, refs.refundOfId);
    if (!purchase) {
      return `Lançamento de referência (refund_of_id) não encontrado: ${refs.refundOfId}`;
    }
    if (
      purchase.direction !== "out" ||
      purchase.isRefund ||
      purchase.transferId !== null
    ) {
      return "refund_of_id deve apontar para uma compra (direction='out', não estorno e não perna de transferência)";
    }
  }
  return null;
}

// ------------------------------------------------------------------- schemas

const CreateTransactionSchema = z.object({
  occurred_on: IsoDate.describe("Data do lançamento (YYYY-MM-DD, America/Sao_Paulo)."),
  account_id: Id.describe("Id da conta (uuid). A conta precisa existir."),
  direction: Direction.describe("'in' = entrada, 'out' = saída."),
  amount_cents: PositiveMoneyCents.describe(
    "Valor em centavos (inteiro > 0; ex.: R$ 15,00 = 1500).",
  ),
  category_id: Id.nullish().describe("Id da categoria (opcional; precisa existir)."),
  description: z.string().trim().min(1).describe("Descrição do lançamento (não vazia)."),
  detail: z.string().nullish().describe("Detalhe livre (opcional)."),
  source: TransactionSource.optional().describe(
    `Origem persistida (opcional; padrão 'manual'). Valores: ${DOMAIN_SOURCES.join(", ")}.`,
  ),
  external_hash: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Hash externo único para dedupe (opcional)."),
  is_refund: z.boolean().optional().describe("true = perna de estorno (deve ser 'in')."),
  refund_of_id: Id.nullish().describe(
    "Id da compra estornada (exige is_refund=true e compra 'out').",
  ),
});

const UpdateTransactionSchema = z.object({
  id: Id.describe("Id do lançamento a atualizar."),
  occurred_on: IsoDate.optional().describe("Nova data (YYYY-MM-DD)."),
  account_id: Id.optional().describe("Nova conta (precisa existir)."),
  direction: Direction.optional().describe("Nova direção ('in'|'out')."),
  amount_cents: PositiveMoneyCents.optional().describe(
    "Novo valor em centavos (inteiro > 0).",
  ),
  category_id: Id.nullish().describe("Nova categoria (null limpa)."),
  description: z.string().trim().min(1).optional().describe("Nova descrição."),
  detail: z.string().nullish().describe("Novo detalhe (null limpa)."),
  is_refund: z
    .boolean()
    .optional()
    .describe("Ajusta a flag de estorno (coerência validada)."),
  refund_of_id: Id.nullish().describe("Ajusta a compra estornada (coerência validada)."),
});

const DeleteTransactionSchema = z.object({
  id: Id.describe("Id do lançamento a excluir."),
});

// -------------------------------------------------------------------- create

async function createTransaction(
  source: TransactionWriteSource,
  args: z.output<typeof CreateTransactionSchema>,
  context: WriteBodyContext,
): Promise<CallToolResult> {
  const isRefund = args.is_refund === true;
  const refundOfId = args.refund_of_id ?? null;
  const categoryId = args.category_id ?? null;
  const detail = args.detail ?? null;
  const sourceValue = args.source ?? "manual";

  const domain = TransactionInput.safeParse({
    occurredOn: args.occurred_on,
    accountId: args.account_id,
    direction: args.direction,
    amountCents: args.amount_cents,
    categoryId,
    description: args.description,
    detail,
    source: sourceValue,
    isRefund,
    refundOfId,
  });
  if (!domain.success) {
    return fail(`create_transaction inválido: ${describeIssues(domain.error)}`);
  }

  const referenceError = await validateReferences(source, context.ownerId, {
    accountId: domain.data.accountId,
    categoryId: categoryId,
    direction: domain.data.direction,
  });
  if (referenceError) return fail(`create_transaction inválido: ${referenceError}`);

  const refundError = await validateRefundLink(source, context.ownerId, {
    isRefund,
    direction: domain.data.direction,
    refundOfId,
  });
  if (refundError) return fail(`create_transaction inválido: ${refundError}`);

  const values: NewTransactionValues = {
    occurredOn: domain.data.occurredOn,
    accountId: domain.data.accountId,
    categoryId: domain.data.categoryId ?? null,
    direction: domain.data.direction,
    amountCents: domain.data.amountCents,
    description: domain.data.description.trim(),
    detail: domain.data.detail ?? null,
    source: sourceValue,
    externalHash: args.external_hash ?? null,
    isRefund,
    refundOfId,
  };

  if (context.dryRun) {
    return ok({
      dryRun: true,
      action: "create",
      transaction: transactionPayload({ id: "(dry-run)", transferId: null, ...values }),
    });
  }

  const created = await source.insertTransaction(context.ownerId, values);
  return ok({ transaction: transactionPayload(created) });
}

// -------------------------------------------------------------------- update

async function updateTransaction(
  source: TransactionWriteSource,
  args: z.output<typeof UpdateTransactionSchema>,
  context: WriteBodyContext,
): Promise<CallToolResult> {
  const patch: TransactionUpdatePatch = {};
  if (args.occurred_on !== undefined) patch.occurredOn = args.occurred_on;
  if (args.account_id !== undefined) patch.accountId = args.account_id;
  if (args.direction !== undefined) patch.direction = args.direction;
  if (args.amount_cents !== undefined) patch.amountCents = args.amount_cents;
  if (args.category_id !== undefined) patch.categoryId = args.category_id;
  if (args.description !== undefined) patch.description = args.description;
  if (args.detail !== undefined) patch.detail = args.detail;
  if (args.is_refund !== undefined) patch.isRefund = args.is_refund;
  if (args.refund_of_id !== undefined) patch.refundOfId = args.refund_of_id;

  if (Object.keys(patch).length === 0) {
    return fail(
      "update_transaction inválido: informe ao menos um campo (occurred_on, account_id, direction, amount_cents, category_id, description, detail, is_refund, refund_of_id)",
    );
  }

  const existing = await source.getTransaction(context.ownerId, args.id);
  if (!existing) {
    return fail(`Lançamento não encontrado: ${args.id}`);
  }
  if (existing.transferId !== null) {
    return fail(
      `Lançamento ${args.id} é perna de transferência (${existing.transferId}); alteração individual não é permitida — trate o par (delete_transaction + create_transfer).`,
    );
  }

  const merged: StoredTransaction = {
    ...existing,
    ...(patch.occurredOn !== undefined ? { occurredOn: patch.occurredOn } : {}),
    ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
    ...(patch.direction !== undefined ? { direction: patch.direction } : {}),
    ...(patch.amountCents !== undefined ? { amountCents: patch.amountCents } : {}),
    ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
    ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
    ...(patch.detail !== undefined ? { detail: patch.detail } : {}),
    ...(patch.isRefund !== undefined ? { isRefund: patch.isRefund } : {}),
    ...(patch.refundOfId !== undefined ? { refundOfId: patch.refundOfId } : {}),
  };

  const domain = TransactionInput.safeParse({
    occurredOn: merged.occurredOn,
    accountId: merged.accountId,
    direction: merged.direction,
    amountCents: merged.amountCents,
    categoryId: merged.categoryId,
    description: merged.description,
    detail: merged.detail,
    source: toDomainSource(merged.source),
    isRefund: merged.isRefund,
    refundOfId: merged.refundOfId,
    transferId: merged.transferId,
  });
  if (!domain.success) {
    return fail(`update_transaction inválido: ${describeIssues(domain.error)}`);
  }

  const referenceError = await validateReferences(source, context.ownerId, {
    accountId: merged.accountId,
    categoryId: merged.categoryId,
    direction: merged.direction,
  });
  if (referenceError) return fail(`update_transaction inválido: ${referenceError}`);

  const refundError = await validateRefundLink(source, context.ownerId, {
    transactionId: args.id,
    isRefund: merged.isRefund,
    direction: merged.direction,
    refundOfId: merged.refundOfId,
  });
  if (refundError) return fail(`update_transaction inválido: ${refundError}`);

  // A purchase with refund legs cannot become an entry (refunds only pair to
  // an `out` purchase); reject instead of silently orphaning the pairing.
  if (
    merged.direction !== "out" &&
    (await source.hasRefundDependents(context.ownerId, args.id))
  ) {
    return fail(
      `update_transaction inválido: lançamento ${args.id} possui estornos vinculados (refund_of_id) e não pode mudar para direction='${merged.direction}'`,
    );
  }

  if (context.dryRun) {
    return ok({
      dryRun: true,
      action: "update",
      transaction: transactionPayload(merged),
    });
  }

  const updated = await source.updateTransaction(context.ownerId, args.id, patch);
  if (!updated) {
    return fail(`Lançamento não encontrado: ${args.id}`);
  }
  return ok({ transaction: transactionPayload(updated) });
}

// -------------------------------------------------------------------- delete

async function deleteTransaction(
  source: TransactionWriteSource,
  args: z.output<typeof DeleteTransactionSchema>,
  context: WriteBodyContext,
): Promise<CallToolResult> {
  const existing = await source.getTransaction(context.ownerId, args.id);
  if (!existing) {
    return fail(`Lançamento não encontrado: ${args.id}`);
  }

  if (existing.transferId !== null) {
    if (context.dryRun) {
      return ok({
        dryRun: true,
        action: "delete",
        id: existing.id,
        transferId: existing.transferId,
        deleteTransferPair: true,
      });
    }
    const deletedPair = await source.deleteTransfer(context.ownerId, existing.transferId);
    if (!deletedPair) {
      return fail(
        `Não foi possível remover a transferência ${existing.transferId} do lançamento ${args.id}`,
      );
    }
    return ok({
      deleted: true,
      id: existing.id,
      transferId: existing.transferId,
      legsDeleted: 2,
      transferDeleted: true,
    });
  }

  if (await source.hasBillPaymentReference(context.ownerId, args.id)) {
    return fail(
      `Lançamento ${args.id} está vinculado a uma conta (bills.paid_transaction_id); desvincule ou reabra a conta antes de excluir.`,
    );
  }

  if (await source.hasRefundDependents(context.ownerId, args.id)) {
    return fail(
      `Lançamento ${args.id} possui estornos vinculados (refund_of_id); remova ou desvincule os estornos antes de excluir.`,
    );
  }

  if (context.dryRun) {
    return ok({ dryRun: true, action: "delete", id: existing.id });
  }

  const deleted = await source.deleteTransaction(context.ownerId, args.id);
  if (!deleted) {
    return fail(`Lançamento não encontrado: ${args.id}`);
  }
  return ok({ deleted: true, id: args.id });
}

// -------------------------------------------------------------------- factory

/** Builds the 3 transaction write tools (scope `write`). */
export function buildWriteTransactionTools(
  source: TransactionWriteSource,
  options: WriteTransactionToolOptions = {},
): ToolDefinition[] {
  const storeOption = options.store ? { store: options.store } : {};

  const createTransactionTool = buildWriteTool({
    name: "create_transaction",
    title: "Criar lançamento",
    description:
      "Cria um lançamento no ledger (occurred_on YYYY-MM-DD, account_id existente, direction 'in'|'out', amount_cents inteiro > 0, category_id opcional existente e coerente com a direção, description, detail opcional, source opcional padrão 'manual', external_hash opcional único). Aceita is_refund/refund_of_id: estorno é sempre 'in' e refund_of_id aponta para uma compra 'out' não estornada nem perna de transferência. Exige idempotency_key (retry com a mesma chave não duplica); dry_run=true valida e retorna a prévia sem persistir. Retorna { transaction } com o registro criado.",
    schema: CreateTransactionSchema,
    ...storeOption,
    body: (args, context) => createTransaction(source, args, context),
  });

  const updateTransactionTool = buildWriteTool({
    name: "update_transaction",
    title: "Atualizar lançamento",
    description:
      "Atualiza parcialmente um lançamento existente (id + occurred_on, account_id, direction, amount_cents, category_id, description, detail, is_refund, refund_of_id). Revalida o estado resultante com as regras do domínio: conta/categoria existentes e coerentes com a direção, estorno sempre 'in' e vinculado a compra 'out', compra com estornos não vira entrada. Perna de transferência não pode ser editada individualmente. Exige idempotency_key; dry_run=true devolve a prévia sem persistir. Retorna { transaction } atualizado.",
    schema: UpdateTransactionSchema,
    ...storeOption,
    body: (args, context) => updateTransaction(source, args, context),
  });

  const deleteTransactionTool = buildWriteTool({
    name: "delete_transaction",
    title: "Excluir lançamento",
    description:
      "Exclui um lançamento pelo id (DELETE real). Se for perna de transferência, remove o par inteiro (delete_transfer). Recusa com mensagem clara quando o lançamento está vinculado a uma conta (bills.paid_transaction_id) ou possui estornos vinculados (refund_of_id). Exige idempotency_key; dry_run=true devolve a prévia sem persistir. Retorna { deleted: true, id }.",
    schema: DeleteTransactionSchema,
    ...storeOption,
    body: (args, context) => deleteTransaction(source, args, context),
  });

  return [createTransactionTool, updateTransactionTool, deleteTransactionTool];
}
