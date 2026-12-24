/**
 * MCP transfer management tools (MIMONEY-MCP-04).
 *
 *   - list_transfers  (scope `read`)  — owner's transfers in [from, to] with
 *                     both legs (out on from_account, in on to_account);
 *   - delete_transfer (scope `write`) — removes the transfer header + BOTH legs
 *                     atomically through the `public.delete_transfer` RPC
 *                     (never a single leg: the deferred constraint trigger
 *                     rejects a half-written pair at COMMIT).
 *
 * Persistence is injected through `TransferManageSource` (Supabase
 * service_role in production via `transfers-source.ts`; in-memory in tests).
 * Every method is owner-scoped because service_role bypasses RLS.
 * `delete_transfer` gets the full write envelope from `buildWriteTool`
 * (scope check, mandatory `idempotency_key`, optional `dry_run`, audit via the
 * registry dispatcher).
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { Id } from "@/lib/domain/schemas";
import type { IdempotencyStore } from "../idempotency";
import type { ToolContext, ToolDefinition, ToolInputSchema } from "../registry";
import { buildWriteTool, type WriteBodyContext } from "../write";
import { formatBrl } from "./read";
import type { StoredTransfer, StoredTransferLeg } from "./write-transfers";

// -------------------------------------------------------------------- source

/** Transfer header + both legs + account names (camelCase, integer cents). */
export interface TransferWithLegs {
  transfer: StoredTransfer;
  /** `[out, in]` when both legs exist. */
  legs: StoredTransferLeg[];
  fromAccountName: string | null;
  toAccountName: string | null;
}

export interface TransferManageSource {
  /** All transfers of the owner (newest first is done by the tool). */
  listTransfers(ownerId: string): Promise<TransferWithLegs[]>;
  getTransfer(ownerId: string, transferId: string): Promise<TransferWithLegs | null>;
  /**
   * Removes the header + BOTH legs in one transaction (RPC delete_transfer).
   * Returns false when the transfer does not exist for this owner.
   */
  deleteTransfer(ownerId: string, transferId: string): Promise<boolean>;
}

export interface TransferToolOptions {
  /** Injected idempotency store (unit tests); defaults to the Supabase sink. */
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

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(raiz)"}: ${issue.message}`)
    .join("; ");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toInputSchema(schema: z.ZodType): ToolInputSchema {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return json as unknown as ToolInputSchema;
}

function legView(
  leg: StoredTransferLeg,
  accountName: string | null,
): Record<string, unknown> {
  return {
    id: leg.id,
    transferId: leg.transferId,
    accountId: leg.accountId,
    account: accountName,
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

function transferView(entry: TransferWithLegs): Record<string, unknown> {
  const { transfer } = entry;
  return {
    id: transfer.id,
    occurredOn: transfer.occurredOn,
    amountCents: transfer.amountCents,
    amountBrl: formatBrl(transfer.amountCents),
    kind: transfer.kind,
    note: transfer.note,
    fromAccountId: transfer.fromAccountId,
    fromAccount: entry.fromAccountName,
    toAccountId: transfer.toAccountId,
    toAccount: entry.toAccountName,
    legs: entry.legs.map((leg) =>
      legView(
        leg,
        leg.accountId === transfer.fromAccountId
          ? entry.fromAccountName
          : leg.accountId === transfer.toAccountId
            ? entry.toAccountName
            : null,
      ),
    ),
  };
}

function legSortKey(leg: StoredTransferLeg): string {
  return `${leg.direction === "out" ? "0" : "1"}:${leg.id}`;
}

// ------------------------------------------------------------- list_transfers

const ListTransfersInput = z
  .object({
    from: z.iso.date().describe("Início do período (inclusive), YYYY-MM-DD."),
    to: z.iso.date().describe("Fim do período (inclusive), YYYY-MM-DD."),
    account: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Filtra por conta de origem OU destino: id (uuid) ou nome (ex.: 'Caixa', 'POD').",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("Máximo de transferências retornadas (padrão 100, máximo 500)."),
  })
  .strict()
  .refine((value) => value.from <= value.to, {
    path: ["to"],
    message: "from deve ser <= to",
  });

const DEFAULT_TRANSFER_LIMIT = 100;

async function runList<T>(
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

function buildListTransfers(source: TransferManageSource): ToolDefinition {
  return {
    name: "list_transfers",
    title: "Transferências entre contas",
    description:
      "Lista as transferências do dono no período [from, to] (inclusive), mais recentes primeiro, cada uma com as DUAS pernas do ledger (out na conta de origem, in na conta de destino), nomes das contas, valor em centavos (amountCents) e formatado (amountBrl), tipo (cdb_apply|cdb_redeem|internal) e nota. Filtros opcionais: account (id ou nome — origem ou destino) e limit (padrão 100, máx 500). Retorna count, totalCount (após filtros) e hasMore. Para saldo use get_balance; transferências não entram no get_realized.",
    scope: "read",
    inputSchema: toInputSchema(ListTransfersInput),
    handler: (input, context) =>
      runList("list_transfers", ListTransfersInput, input, async (query) => {
        const limit = query.limit ?? DEFAULT_TRANSFER_LIMIT;
        const all = await source.listTransfers(context.ownerId);
        const needle = query.account?.toLowerCase();

        const filtered = all
          .filter(
            (entry) =>
              entry.transfer.occurredOn >= query.from &&
              entry.transfer.occurredOn <= query.to,
          )
          .filter((entry) => {
            if (!needle) return true;
            const { transfer } = entry;
            if (transfer.fromAccountId === query.account) return true;
            if (transfer.toAccountId === query.account) return true;
            return (
              (entry.fromAccountName ?? "").toLowerCase() === needle ||
              (entry.toAccountName ?? "").toLowerCase() === needle
            );
          })
          .map((entry) => ({
            ...entry,
            legs: [...entry.legs].sort((a, b) =>
              legSortKey(a).localeCompare(legSortKey(b)),
            ),
          }))
          .sort((a, b) => {
            if (a.transfer.occurredOn !== b.transfer.occurredOn) {
              return a.transfer.occurredOn < b.transfer.occurredOn ? 1 : -1;
            }
            return a.transfer.id.localeCompare(b.transfer.id);
          });

        const page = filtered.slice(0, limit);
        return ok({
          from: query.from,
          to: query.to,
          count: page.length,
          totalCount: filtered.length,
          hasMore: filtered.length > page.length,
          limit,
          transfers: page.map(transferView),
        });
      }),
  };
}

// ------------------------------------------------------------ delete_transfer

const DeleteTransferInput = z.object({
  transfer_id: Id.describe(
    "Id da transferência (uuid, registro em transfers). Remove o cabeçalho e as DUAS pernas de uma vez.",
  ),
});

async function deleteTransfer(
  source: TransferManageSource,
  args: z.output<typeof DeleteTransferInput>,
  context: WriteBodyContext,
): Promise<CallToolResult> {
  const found = await source.getTransfer(context.ownerId, args.transfer_id);
  if (!found) return fail("Transferência não encontrada.");

  const payload = {
    dryRun: context.dryRun,
    action: "delete",
    deleted: false,
    transfer: transferView(found),
    legsRemoved: found.legs.length,
  };

  if (context.dryRun) return ok(payload);

  try {
    const removed = await source.deleteTransfer(context.ownerId, args.transfer_id);
    if (!removed) return fail("Transferência não encontrada.");
  } catch (error) {
    return fail(`delete_transfer falhou: ${errorMessage(error)}`);
  }

  return ok({ ...payload, dryRun: false, deleted: true, id: found.transfer.id });
}

function buildDeleteTransfer(
  source: TransferManageSource,
  options: TransferToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "delete_transfer",
    title: "Excluir transferência",
    description:
      "Exclui uma transferência do dono de forma ATÔMICA: remove o cabeçalho em transfers e as DUAS pernas do ledger (out na origem + in no destino) na mesma transação via RPC delete_transfer — nunca deixa perna órfã. O saldo das contas volta ao estado anterior (get_balance). Recusa transferência inexistente ou de outro dono. Exige token scope write, idempotency_key (retry com a mesma chave não exclui duas vezes) e aceita dry_run=true (valida e devolve a prévia sem excluir). Retorna { deleted: true, id, legsRemoved, transfer }.",
    schema: DeleteTransferInput,
    ...(options.store ? { store: options.store } : {}),
    body: (args, context) => deleteTransfer(source, args, context),
  });
}

// -------------------------------------------------------------------- factory

/** Builds the transfer management tools: `list_transfers` (read) + `delete_transfer` (write). */
export function buildTransferTools(
  source: TransferManageSource,
  options: TransferToolOptions = {},
): ToolDefinition[] {
  return [buildListTransfers(source), buildDeleteTransfer(source, options)];
}

/** Re-export for the registry lazy source typing. */
export type { ToolContext };
