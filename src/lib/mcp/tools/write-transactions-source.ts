/**
 * Supabase-backed `TransactionWriteSource` for the transaction write tools
 * (TASK-4.2).
 *
 * Server-only: uses the service_role client and scopes EVERY query by
 * `owner_id` (the token's owner). No business rule lives here — only row
 * mapping and error translation (constraint violations become readable
 * messages instead of leaking Postgres internals).
 */

import "server-only";

import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type {
  NewTransactionValues,
  StoredTransaction,
  TransactionDirection,
  TransactionUpdatePatch,
  TransactionWriteSource,
} from "./write-transactions";

interface TransactionRow {
  id: string;
  occurred_on: string;
  account_id: string;
  category_id: string | null;
  direction: TransactionDirection;
  amount_cents: number | string;
  description: string;
  detail: string | null;
  source: string | null;
  external_hash: string | null;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
}

const SELECT_COLUMNS =
  "id, occurred_on, account_id, category_id, direction, amount_cents, description, detail, source, external_hash, is_refund, refund_of_id, transfer_id";

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function mapRow(row: TransactionRow): StoredTransaction {
  return {
    id: row.id,
    occurredOn: row.occurred_on,
    accountId: row.account_id,
    categoryId: row.category_id,
    direction: row.direction,
    amountCents: toCents(row.amount_cents),
    description: row.description,
    detail: row.detail,
    source: row.source,
    externalHash: row.external_hash,
    isRefund: row.is_refund,
    refundOfId: row.refund_of_id,
    transferId: row.transfer_id,
  };
}

/** Translates Postgres errors into readable messages (no stack/DSN leak). */
function dbError(
  context: string,
  error: { code?: string | null; message: string },
): Error {
  switch (error.code) {
    case "23505":
      return new Error(
        `${context}: já existe um lançamento com esses dados (external_hash duplicado).`,
      );
    case "23503":
      return new Error(`${context}: conta ou categoria inválida.`);
    case "23514":
      return new Error(`${context}: os dados violam uma regra do lançamento.`);
    default:
      return new Error(`${context}: ${error.message}`);
  }
}

export function createSupabaseTransactionWriteSource(): TransactionWriteSource {
  return {
    async findAccount(ownerId, accountId) {
      const { data, error } = await supabaseAdmin
        .from("accounts")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("id", accountId)
        .maybeSingle();
      if (error) throw dbError("accounts", error);
      return data ? { id: (data as { id: string }).id } : null;
    },

    async findCategory(ownerId, categoryId) {
      const { data, error } = await supabaseAdmin
        .from("categories")
        .select("id, direction")
        .eq("owner_id", ownerId)
        .eq("id", categoryId)
        .maybeSingle();
      if (error) throw dbError("categories", error);
      if (!data) return null;
      const row = data as { id: string; direction: TransactionDirection };
      return { id: row.id, direction: row.direction };
    },

    async getTransaction(ownerId, id) {
      const { data, error } = await supabaseAdmin
        .from("transactions")
        .select(SELECT_COLUMNS)
        .eq("owner_id", ownerId)
        .eq("id", id)
        .maybeSingle();
      if (error) throw dbError("transactions", error);
      return data ? mapRow(data as TransactionRow) : null;
    },

    async hasBillPaymentReference(ownerId, transactionId) {
      const { data, error } = await supabaseAdmin
        .from("bills")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("paid_transaction_id", transactionId)
        .limit(1);
      if (error) throw dbError("bills", error);
      return (data ?? []).length > 0;
    },

    async hasRefundDependents(ownerId, transactionId) {
      const { data, error } = await supabaseAdmin
        .from("transactions")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("refund_of_id", transactionId)
        .limit(1);
      if (error) throw dbError("transactions", error);
      return (data ?? []).length > 0;
    },

    async insertTransaction(ownerId, values: NewTransactionValues) {
      const { data, error } = await supabaseAdmin
        .from("transactions")
        .insert({
          owner_id: ownerId,
          occurred_on: values.occurredOn,
          account_id: values.accountId,
          category_id: values.categoryId,
          direction: values.direction,
          amount_cents: values.amountCents,
          description: values.description,
          detail: values.detail,
          source: values.source,
          external_hash: values.externalHash,
          is_refund: values.isRefund,
          refund_of_id: values.refundOfId,
        })
        .select(SELECT_COLUMNS)
        .single();
      if (error) throw dbError("create_transaction", error);
      return mapRow(data as TransactionRow);
    },

    async updateTransaction(ownerId, id, patch: TransactionUpdatePatch) {
      const row: Record<string, unknown> = {};
      if (patch.occurredOn !== undefined) row.occurred_on = patch.occurredOn;
      if (patch.accountId !== undefined) row.account_id = patch.accountId;
      if (patch.direction !== undefined) row.direction = patch.direction;
      if (patch.amountCents !== undefined) row.amount_cents = patch.amountCents;
      if (patch.categoryId !== undefined) row.category_id = patch.categoryId;
      if (patch.description !== undefined) row.description = patch.description;
      if (patch.detail !== undefined) row.detail = patch.detail;
      if (patch.isRefund !== undefined) row.is_refund = patch.isRefund;
      if (patch.refundOfId !== undefined) row.refund_of_id = patch.refundOfId;

      const { data, error } = await supabaseAdmin
        .from("transactions")
        .update(row)
        .eq("owner_id", ownerId)
        .eq("id", id)
        .select(SELECT_COLUMNS)
        .maybeSingle();
      if (error) throw dbError("update_transaction", error);
      return data ? mapRow(data as TransactionRow) : null;
    },

    async deleteTransaction(ownerId, id) {
      const { data, error } = await supabaseAdmin
        .from("transactions")
        .delete()
        .eq("owner_id", ownerId)
        .eq("id", id)
        .select("id");
      if (error) throw dbError("delete_transaction", error);
      return (data ?? []).length > 0;
    },

    async deleteTransfer(ownerId, transferId) {
      // Ownership check before the RPC (service_role bypasses RLS).
      const { data: owned, error: ownedError } = await supabaseAdmin
        .from("transactions")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("transfer_id", transferId)
        .limit(1);
      if (ownedError) throw dbError("transactions", ownedError);
      if ((owned ?? []).length === 0) return false;

      const { data, error } = await supabaseAdmin.rpc("delete_transfer", {
        p_transfer_id: transferId,
      });
      if (error) throw dbError("delete_transfer", error);
      return data === true;
    },
  };
}
