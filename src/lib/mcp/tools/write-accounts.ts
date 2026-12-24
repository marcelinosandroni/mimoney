/**
 * MCP write tools for accounts (MIMONEY-MCP-02).
 *
 * Two write tools built on `buildWriteTool`, so every call gets the scope
 * check, mandatory `idempotency_key`, optional `dry_run` and the audit wrapper
 * for free:
 *
 *   - `upsert_account` creates or edits an account (`accounts`): name,
 *     kind (cash|bank|liquidity), usable, outside_balance and opening_cents.
 *     Name is unique per owner. Omitted booleans default to the table
 *     defaults (usable=true, outside_balance=false, opening_cents=0) so a
 *     simple create is `{ name, kind }`. Only the managed columns are written;
 *     columns outside the MCP surface (institution, card_mask, note) are kept
 *     untouched on update.
 *
 *   - `delete_account` hard-deletes an empty account. It REFUSES (domain
 *     error, nothing deleted) when the account still has ledger rows or
 *     transfer legs pointing at it — DB FKs are `on delete restrict`, so the
 *     refusal also happens there, but here it is a clear message with counts.
 *
 * Ownership lives in the source: `AccountWriteSource` receives `ownerId` on
 * every call and filters by it, so a cross-owner id is simply "not found".
 * No business rule is re-implemented here: the account shape is validated by
 * the domain `Account` schema.
 */

import { randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { Account, type AccountKind, MoneyCents } from "@/lib/domain/schemas";
import type { IdempotencyStore } from "../idempotency";
import type { ToolDefinition } from "../registry";
import { buildWriteTool, type WriteBodyContext } from "../write";

// -------------------------------------------------------------------- source

/** Account kinds the MCP may create/edit (cards are managed in the UI only). */
export const MANAGED_ACCOUNT_KINDS = ["cash", "bank", "liquidity"] as const;
export type ManagedAccountKind = (typeof MANAGED_ACCOUNT_KINDS)[number];

/** Account row as persisted in `public.accounts` (camelCase). */
export interface StoredAccount {
  id: string;
  name: string;
  kind: AccountKind;
  usable: boolean;
  outsideBalance: boolean;
  openingCents: number;
  isActive: boolean;
}

export interface AccountLinkedCounts {
  transactions: number;
  transfers: number;
}

export interface AccountWriteSource {
  /** Every account of the owner (active and inactive), ordered by name. */
  accounts(ownerId: string): Promise<StoredAccount[]>;
  getAccount(ownerId: string, accountId: string): Promise<StoredAccount | null>;
  insertAccount(ownerId: string, account: StoredAccount): Promise<void>;
  /** Updates only the MCP-managed columns of an existing owner account. */
  updateAccount(ownerId: string, account: StoredAccount): Promise<void>;
  /** Rows blocking deletion: ledger rows on the account + transfer legs. */
  countLinked(ownerId: string, accountId: string): Promise<AccountLinkedCounts>;
  deleteAccount(ownerId: string, accountId: string): Promise<void>;
}

export interface AccountWriteToolOptions {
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

function isUniqueViolation(error: unknown): boolean {
  const message = errorMessage(error);
  return message.includes("23505") || /duplicate key/i.test(message);
}

function accountView(account: StoredAccount): Record<string, unknown> {
  return {
    id: account.id,
    name: account.name,
    kind: account.kind,
    usable: account.usable,
    outsideBalance: account.outsideBalance,
    openingCents: account.openingCents,
    isActive: account.isActive,
  };
}

function findByName(
  accounts: readonly StoredAccount[],
  name: string,
  exceptId: string | null,
): StoredAccount | null {
  const needle = name.trim();
  return (
    accounts.find(
      (account) => account.id !== exceptId && account.name.trim() === needle,
    ) ?? null
  );
}

// ------------------------------------------------------------- upsert_account

const UpsertAccountInput = z
  .object({
    id: z
      .uuid()
      .optional()
      .describe("Id da conta a editar. Omitido = cria uma conta nova com id gerado."),
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .describe("Nome da conta (único do dono, até 60 caracteres)."),
    kind: z
      .enum(MANAGED_ACCOUNT_KINDS)
      .describe("Tipo: cash (caixa), bank (banco) ou liquidity (CDB/liquidez)."),
    usable: z
      .boolean()
      .default(true)
      .describe("Entra no saldo disponível? (padrão true)."),
    outside_balance: z
      .boolean()
      .default(false)
      .describe("Fica fora do saldo mesmo se usável? (padrão false)."),
    opening_cents: MoneyCents.default(0).describe(
      "Saldo inicial em centavos (inteiro >= 0, padrão 0).",
    ),
  })
  .strict();

function buildUpsertAccount(
  source: AccountWriteSource,
  options: AccountWriteToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "upsert_account",
    title: "Criar ou atualizar conta",
    description:
      "Cria (sem id) ou edita (com id) uma conta do dono na tabela accounts: name (único), kind (cash|bank|liquidity), usable (padrão true), outside_balance (padrão false) e opening_cents em centavos (padrão 0). Só altera as colunas do escopo MCP (institution/card_mask/note ficam como estão). Nomes duplicados do mesmo dono são recusados; id de outro dono = conta não encontrada. Exige scope write, idempotency_key e aceita dry_run.",
    schema: UpsertAccountInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const existing = args.id ? await source.getAccount(context.ownerId, args.id) : null;
      if (args.id && !existing) return fail("Conta não encontrada.");

      const accounts = await source.accounts(context.ownerId);
      const duplicate = findByName(accounts, args.name, existing?.id ?? null);
      if (duplicate) {
        return fail(
          `Já existe uma conta com o nome "${args.name}" (id ${duplicate.id}); escolha outro nome.`,
        );
      }

      const id = existing?.id ?? randomUUID();
      const parsed = Account.safeParse({
        id,
        name: args.name,
        kind: args.kind,
        usable: args.usable,
        outsideBalance: args.outside_balance,
        openingCents: args.opening_cents,
        isActive: existing?.isActive ?? true,
      });
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "(raiz)"}: ${issue.message}`)
          .join("; ");
        return fail(`upsert_account inválido: ${detail}`);
      }

      const account: StoredAccount = {
        id,
        name: parsed.data.name,
        kind: parsed.data.kind,
        usable: parsed.data.usable,
        outsideBalance: parsed.data.outsideBalance,
        openingCents: parsed.data.openingCents,
        isActive: parsed.data.isActive,
      };

      const payload = {
        dryRun: context.dryRun,
        created: existing === null,
        updated: existing !== null,
        account: accountView(account),
      };
      if (context.dryRun) return ok(payload);

      try {
        if (existing) {
          await source.updateAccount(context.ownerId, account);
        } else {
          await source.insertAccount(context.ownerId, account);
        }
      } catch (error) {
        if (isUniqueViolation(error)) {
          return fail(
            `Já existe uma conta com o nome "${args.name}"; escolha outro nome.`,
          );
        }
        return fail(`upsert_account falhou: ${errorMessage(error)}`);
      }
      return ok(payload);
    },
  });
}

// ------------------------------------------------------------- delete_account

const DeleteAccountInput = z
  .object({
    account_id: z.uuid().describe("Id da conta a excluir."),
  })
  .strict();

function linkedSummary(name: string, counts: AccountLinkedCounts): string {
  const parts: string[] = [];
  if (counts.transactions > 0) {
    parts.push(`${counts.transactions} lançamento${counts.transactions > 1 ? "s" : ""}`);
  }
  if (counts.transfers > 0) {
    parts.push(`${counts.transfers} transferência${counts.transfers > 1 ? "s" : ""}`);
  }
  return `delete_account bloqueado: a conta "${name}" tem ${parts.join(" e ")} vinculado${
    counts.transactions + counts.transfers > 1 ? "s" : ""
  }. Exclua os lançamentos/transferências antes de excluir a conta.`;
}

function buildDeleteAccount(
  source: AccountWriteSource,
  options: AccountWriteToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "delete_account",
    title: "Excluir conta vazia",
    description:
      "Exclui definitivamente uma conta do dono que não tem nada vinculado. Recusa com erro de domínio (nada é apagado) se houver lançamentos ou transferências apontando para a conta, informando as quantidades. Id de outro dono = conta não encontrada. Exige scope write, idempotency_key e aceita dry_run (que também valida os vínculos).",
    schema: DeleteAccountInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const account = await source.getAccount(context.ownerId, args.account_id);
      if (!account) return fail("Conta não encontrada.");

      const counts = await source.countLinked(context.ownerId, account.id);
      if (counts.transactions > 0 || counts.transfers > 0) {
        return fail(linkedSummary(account.name, counts));
      }

      const payload = {
        dryRun: context.dryRun,
        deleted: true,
        accountId: account.id,
        name: account.name,
      };
      if (context.dryRun) return ok(payload);

      try {
        await source.deleteAccount(context.ownerId, account.id);
      } catch (error) {
        return fail(`delete_account falhou: ${errorMessage(error)}`);
      }
      return ok(payload);
    },
  });
}

// ----------------------------------------------------------------- tool builder

export function buildWriteAccountTools(
  source: AccountWriteSource,
  options: AccountWriteToolOptions = {},
): ToolDefinition[] {
  return [buildUpsertAccount(source, options), buildDeleteAccount(source, options)];
}
