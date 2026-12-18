/**
 * MCP write tool `create_transfer` (TASK-4.4, plan §6.1 / §8).
 *
 * A transfer is an ATOMIC PAIR of transaction legs (plan §3 rules 11-13):
 *   - one `out` leg on from_account_id
 *   - one `in` leg on to_account_id
 *   - same amount (integer cents > 0), same date, same transfer id
 *   - never a refund, never categorized
 * Because both legs carry `transfer_id`, the realized totals ignore them
 * (`get_realized` unchanged) while `get_balance` moves money between accounts
 * (the available total only changes distribution, never patrimony).
 *
 * Validation is delegated to `lib/domain/transfers.ts` (`createTransferPair` +
 * `isValidTransferPair`): unknown/inactive account, same account, non-positive
 * or non-integer amount, bad date and unknown kind are all rejected there.
 * Persistence is delegated to `TransferWriteSource`, whose Supabase
 * implementation calls the `public.create_transfer(...)` RPC (single
 * transaction inserting header + both legs; a failure rolls the whole pair
 * back). There is deliberately NO method to persist a single leg.
 *
 * `idempotency_key` (mandatory) and `dry_run` (optional) are added by
 * `buildWriteTool`; audit is written once per call by the registry dispatcher.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { Id, IsoDate, PositiveMoneyCents } from "@/lib/domain/schemas";
import {
  createTransferPair,
  isValidTransferPair,
  TRANSFER_KINDS,
  type TransferAccount,
  type TransferKind,
  type TransferPair,
} from "@/lib/domain/transfers";
import type { IdempotencyStore } from "../idempotency";
import type { ToolDefinition } from "../registry";
import { buildWriteTool, type WriteBodyContext } from "../write";
import { formatBrl } from "./read";

// -------------------------------------------------------------------- source

/** Transfer header as persisted in `public.transfers` (camelCase). */
export interface StoredTransfer {
  id: string;
  fromAccountId: string;
  toAccountId: string;
  amountCents: number;
  occurredOn: string;
  kind: TransferKind;
  note: string | null;
}

/** One persisted transfer leg (camelCase, integer cents). */
export interface StoredTransferLeg {
  id: string;
  transferId: string;
  accountId: string;
  direction: "in" | "out";
  amountCents: number;
  occurredOn: string;
  description: string;
  detail: string | null;
  source: string;
  isRefund: boolean;
  categoryId: string | null;
}

export interface StoredTransferPair {
  transfer: StoredTransfer;
  /** Ordered `[out, in]`: out on fromAccountId, in on toAccountId. */
  legs: readonly [StoredTransferLeg, StoredTransferLeg];
}

/**
 * Persistence boundary for `create_transfer`. Every method is scoped by
 * `ownerId` (the token owner). `createTransfer` MUST insert header + both legs
 * in one transaction (RPC) and MUST fail as a whole on any error — never a
 * single leg.
 */
export interface TransferWriteSource {
  findAccount(ownerId: string, accountId: string): Promise<TransferAccount | null>;
  createTransfer(ownerId: string, pair: TransferPair): Promise<StoredTransferPair>;
}

export interface WriteTransferToolOptions {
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

function transferPayload(transfer: StoredTransfer): Record<string, unknown> {
  return {
    id: transfer.id,
    fromAccountId: transfer.fromAccountId,
    toAccountId: transfer.toAccountId,
    amountCents: transfer.amountCents,
    amountBrl: formatBrl(transfer.amountCents),
    occurredOn: transfer.occurredOn,
    kind: transfer.kind,
    note: transfer.note,
  };
}

function legPayload(leg: StoredTransferLeg): Record<string, unknown> {
  return {
    id: leg.id,
    transferId: leg.transferId,
    accountId: leg.accountId,
    direction: leg.direction,
    amountCents: leg.amountCents,
    amountBrl: formatBrl(leg.amountCents),
    occurredOn: leg.occurredOn,
    description: leg.description,
    detail: leg.detail,
    source: leg.source,
    isRefund: leg.isRefund,
    categoryId: leg.categoryId,
  };
}

// --------------------------------------------------------------------- schema

const CreateTransferSchema = z.object({
  from_account_id: Id.describe("Id da conta de origem (uuid; conta ativa do dono)."),
  to_account_id: Id.describe(
    "Id da conta de destino (uuid; conta ativa do dono, diferente da origem).",
  ),
  amount_cents: PositiveMoneyCents.describe(
    "Valor da transferência em centavos (inteiro > 0; ex.: R$ 2.000,00 = 200000).",
  ),
  occurred_on: IsoDate.describe("Data da transferência (YYYY-MM-DD, America/Sao_Paulo)."),
  description: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Descrição/nota opcional (até 200 caracteres)."),
  kind: z
    .enum(TRANSFER_KINDS)
    .optional()
    .describe(
      `Tipo da transferência (opcional; padrão inferido pelas contas: ${TRANSFER_KINDS.join(", ")}).`,
    ),
});

// -------------------------------------------------------------------- body

async function createTransfer(
  source: TransferWriteSource,
  args: z.output<typeof CreateTransferSchema>,
  context: WriteBodyContext,
): Promise<CallToolResult> {
  const [fromAccount, toAccount] = await Promise.all([
    source.findAccount(context.ownerId, args.from_account_id),
    source.findAccount(context.ownerId, args.to_account_id),
  ]);

  // Deduplicate (same id for both sides is rejected by the domain schema).
  const accountsById = new Map<string, TransferAccount>();
  if (fromAccount) accountsById.set(fromAccount.id, fromAccount);
  if (toAccount) accountsById.set(toAccount.id, toAccount);

  let pair: TransferPair;
  try {
    pair = createTransferPair(
      {
        fromAccountId: args.from_account_id,
        toAccountId: args.to_account_id,
        amountCents: args.amount_cents,
        date: args.occurred_on,
        ...(args.description !== undefined ? { description: args.description } : {}),
        ...(args.kind !== undefined ? { kind: args.kind } : {}),
      },
      [...accountsById.values()],
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return fail(`create_transfer inválido: ${describeIssues(error)}`);
    }
    throw error;
  }

  // Defensive guarantee: the domain pair is always exactly 2 consistent legs.
  if (!isValidTransferPair(pair.legs)) {
    return fail(
      "create_transfer inválido: par de pernas inconsistente (nunca grava perna única)",
    );
  }

  if (context.dryRun) {
    return ok({
      dryRun: true,
      action: "create",
      transfer: transferPayload({ ...pair.transfer, id: "(dry-run)" }),
      legs: pair.legs.map((leg, index) => ({
        ...legPayload({
          ...leg,
          id: `(dry-run)-${index === 0 ? "out" : "in"}`,
          transferId: "(dry-run)",
        }),
      })),
    });
  }

  const created = await source.createTransfer(context.ownerId, pair);
  if (created.legs.length !== 2) {
    throw new Error(
      `create_transfer: par incompleto retornado pela persistência (${created.legs.length} perna(s)); transferência nunca é gravada com perna única`,
    );
  }
  return ok({
    transfer: transferPayload(created.transfer),
    legs: created.legs.map(legPayload),
  });
}

// -------------------------------------------------------------------- factory

/** Builds the `create_transfer` write tool (scope `write`). */
export function buildWriteTransferTools(
  source: TransferWriteSource,
  options: WriteTransferToolOptions = {},
): ToolDefinition[] {
  const storeOption = options.store ? { store: options.store } : {};

  const createTransferTool = buildWriteTool({
    name: "create_transfer",
    title: "Criar transferência",
    description:
      "Cria uma transferência interna como PAR atômico de duas pernas no ledger: uma saída (out) na from_account_id e uma entrada (in) na to_account_id, mesmo valor, mesma data e mesmo transfer_id. Valida contas ativas e distintas, amount_cents inteiro > 0, occurred_on YYYY-MM-DD e kind opcional (cdb_apply|cdb_redeem|internal; padrão inferido pelas contas). As pernas nunca são estorno nem têm categoria, então get_realized fica inalterado e get_balance só redistribui entre as contas. Nunca grava perna única (RPC create_transfer insere cabeçalho + 2 pernas na mesma transação). Exige idempotency_key (retry com a mesma chave não duplica); dry_run=true valida e devolve a prévia sem persistir. Retorna { transfer, legs: [out, in] }.",
    schema: CreateTransferSchema,
    ...storeOption,
    body: (args, context) => createTransfer(source, args, context),
  });

  return [createTransferTool];
}
