/**
 * Supabase-backed `BillWriteSource` for the MCP bill/refund write tools
 * (TASK-4.3). Server-only: service_role client, every query scoped by
 * `owner_id` (the token's owner). No business rules live here — only row
 * mapping and persistence. The action flow mirrors `app/contas/actions.ts`
 * (insert transaction with unique external_hash, guarded bill link, next
 * recurrence upsert with `on conflict do nothing`).
 */

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { Bill, type BillStatus } from "@/lib/domain/schemas";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type {
  BillWriteSource,
  NewTransactionInput,
  WriteAccount,
  WriteTransaction,
} from "./write-bills";

interface AccountRow {
  id: string;
  name: string;
  kind: WriteAccount["kind"];
  usable: boolean;
  outside_balance: boolean;
  is_active: boolean;
}

interface BillRow {
  id: string;
  kind: Bill["kind"];
  description: string;
  amount_min_cents: number | string;
  amount_max_cents: number | string;
  precision: Bill["precision"];
  due_on: string | null;
  status: Bill["status"];
  recurrence: Bill["recurrence"];
  source: string | null;
  note: string | null;
  priority: number;
  paid_transaction_id: string | null;
}

interface TransactionRow {
  id: string;
  occurred_on: string;
  account_id: string;
  direction: "in" | "out";
  amount_cents: number | string;
  category_id: string | null;
  description: string;
  detail: string | null;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
  external_hash: string | null;
  source: string | null;
}

const BILL_COLUMNS =
  "id, kind, description, amount_min_cents, amount_max_cents, precision, due_on, status, recurrence, source, note, priority, paid_transaction_id";
const TRANSACTION_COLUMNS =
  "id, occurred_on, account_id, direction, amount_cents, category_id, description, detail, is_refund, refund_of_id, transfer_id, external_hash, source";

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function toBill(row: BillRow): Bill {
  return Bill.parse({
    id: row.id,
    kind: row.kind,
    description: row.description,
    amountMinCents: toCents(row.amount_min_cents),
    amountMaxCents: toCents(row.amount_max_cents),
    precision: row.precision,
    dueOn: row.due_on,
    status: row.status,
    recurrence: row.recurrence,
    source: row.source,
    note: row.note,
    priority: row.priority,
    paidTransactionId: row.paid_transaction_id,
  });
}

function toBillRecord(ownerId: string, bill: Bill): Record<string, unknown> {
  return {
    owner_id: ownerId,
    id: bill.id,
    kind: bill.kind,
    description: bill.description,
    amount_min_cents: bill.amountMinCents,
    amount_max_cents: bill.amountMaxCents,
    precision: bill.precision,
    due_on: bill.dueOn,
    status: bill.status,
    recurrence: bill.recurrence,
    source: bill.source ?? null,
    note: bill.note ?? null,
    priority: bill.priority,
    paid_transaction_id: bill.paidTransactionId,
  };
}

function toTransaction(row: TransactionRow): WriteTransaction {
  return {
    id: row.id,
    occurredOn: row.occurred_on,
    accountId: row.account_id,
    direction: row.direction,
    amountCents: toCents(row.amount_cents),
    categoryId: row.category_id,
    description: row.description,
    detail: row.detail,
    isRefund: row.is_refund,
    refundOfId: row.refund_of_id,
    transferId: row.transfer_id,
    externalHash: row.external_hash,
    source: row.source,
  };
}

function dbError(label: string, error: { code?: string | null; message: string }): Error {
  return new Error(`${label}: ${error.message}${error.code ? ` (${error.code})` : ""}`);
}

export function createSupabaseBillWriteSource(
  client: SupabaseClient = supabaseAdmin,
): BillWriteSource {
  return {
    async accounts(ownerId) {
      const { data, error } = await client
        .from("accounts")
        .select("id, name, kind, usable, outside_balance, is_active")
        .eq("owner_id", ownerId)
        .order("name");
      if (error) throw dbError("accounts", error);
      return ((data ?? []) as AccountRow[]).map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        usable: row.usable,
        outsideBalance: row.outside_balance,
        isActive: row.is_active,
      }));
    },

    async getBill(ownerId, billId) {
      const { data, error } = await client
        .from("bills")
        .select(BILL_COLUMNS)
        .eq("owner_id", ownerId)
        .eq("id", billId)
        .maybeSingle();
      if (error) throw dbError("bills", error);
      return data ? toBill(data as unknown as BillRow) : null;
    },

    async insertBill(ownerId, bill) {
      const { error } = await client.from("bills").insert(toBillRecord(ownerId, bill));
      if (error) throw dbError("insert bills", error);
    },

    async updateBill(ownerId, bill) {
      const { owner_id: _owner, ...fields } = toBillRecord(ownerId, bill);
      const { data, error } = await client
        .from("bills")
        .update(fields)
        .eq("owner_id", ownerId)
        .eq("id", bill.id)
        .select("id")
        .maybeSingle();
      if (error) throw dbError("update bills", error);
      if (!data) throw new Error(`bill ${bill.id} não encontrada para atualizar`);
    },

    async insertBillIfAbsent(ownerId, bill) {
      const { error } = await client.from("bills").upsert(toBillRecord(ownerId, bill), {
        onConflict: "owner_id,id",
        ignoreDuplicates: true,
      });
      if (error) throw dbError("upsert next bill", error);
    },

    async getTransactions(ownerId) {
      const { data, error } = await client
        .from("transactions")
        .select(TRANSACTION_COLUMNS)
        .eq("owner_id", ownerId);
      if (error) throw dbError("transactions", error);
      return ((data ?? []) as TransactionRow[]).map(toTransaction);
    },

    async insertTransactionIdempotent(ownerId, input: NewTransactionInput) {
      const { data, error } = await client
        .from("transactions")
        .insert({
          owner_id: ownerId,
          occurred_on: input.occurredOn,
          account_id: input.accountId,
          direction: input.direction,
          amount_cents: input.amountCents,
          category_id: input.categoryId,
          description: input.description,
          detail: input.detail,
          source: "manual",
          is_refund: false,
          external_hash: input.externalHash,
        })
        .select("id")
        .single();

      if (!error && data) {
        return { id: String((data as { id: string }).id), alreadyExisted: false };
      }
      if (error?.code === "23505") {
        const { data: existing, error: lookupError } = await client
          .from("transactions")
          .select("id")
          .eq("owner_id", ownerId)
          .eq("external_hash", input.externalHash)
          .maybeSingle();
        if (lookupError || !existing) {
          throw dbError("lookup transaction by external_hash", lookupError ?? error);
        }
        return { id: String((existing as { id: string }).id), alreadyExisted: true };
      }
      throw dbError("insert transaction", error ?? { message: "sem retorno" });
    },

    async deleteTransaction(ownerId, transactionId) {
      const { error } = await client
        .from("transactions")
        .delete()
        .eq("owner_id", ownerId)
        .eq("id", transactionId);
      if (error) throw dbError("delete transaction", error);
    },

    async linkBillPayment(ownerId, billId, status: BillStatus, transactionId) {
      const { data, error } = await client
        .from("bills")
        .update({ status, paid_transaction_id: transactionId })
        .eq("owner_id", ownerId)
        .eq("id", billId)
        .is("paid_transaction_id", null)
        .select("id")
        .returns<{ id: string }[]>();
      if (error) throw dbError("link bill payment", error);
      return (data ?? []).length > 0;
    },

    async linkRefund(ownerId, refundId, purchaseId) {
      const { data, error } = await client
        .from("transactions")
        .update({ refund_of_id: purchaseId })
        .eq("owner_id", ownerId)
        .eq("id", refundId)
        .select("id")
        .maybeSingle();
      if (error) throw dbError("link refund", error);
      if (!data) throw new Error(`estorno ${refundId} não encontrado para parear`);
    },

    async deleteBill(ownerId, billId) {
      const { data, error } = await client
        .from("bills")
        .delete()
        .eq("owner_id", ownerId)
        .eq("id", billId)
        .select("id");
      if (error) throw dbError("delete bill", error);
      return (data ?? []).length > 0;
    },
  };
}
