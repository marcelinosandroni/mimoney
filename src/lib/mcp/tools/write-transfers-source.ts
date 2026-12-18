/**
 * Supabase-backed `TransferWriteSource` for the `create_transfer` tool
 * (TASK-4.4).
 *
 * Server-only: uses the service_role client and scopes every query by
 * `owner_id` (the token's owner). Atomicity comes from the existing
 * `public.create_transfer(...)` RPC (migration 20261218121000_transfers.sql):
 * it inserts the `transfers` header + the two `transactions` legs in a single
 * statement/transaction, and the deferred constraint triggers reject any
 * half-written pair at COMMIT. A failure rolls the whole pair back.
 */

import "server-only";

import type { TransferAccount, TransferKind, TransferPair } from "@/lib/domain/transfers";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type {
  StoredTransfer,
  StoredTransferLeg,
  StoredTransferPair,
  TransferWriteSource,
} from "./write-transfers";

interface TransferRow {
  id: string;
  from_account_id: string;
  to_account_id: string;
  amount_cents: number | string;
  occurred_on: string;
  kind: TransferKind;
  note: string | null;
}

interface TransferLegRow {
  id: string;
  transfer_id: string;
  account_id: string;
  direction: "in" | "out";
  amount_cents: number | string;
  occurred_on: string;
  description: string;
  detail: string | null;
  source: string;
  is_refund: boolean;
  category_id: string | null;
}

const LEG_COLUMNS =
  "id, transfer_id, account_id, direction, amount_cents, occurred_on, description, detail, source, is_refund, category_id";

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function mapTransfer(row: TransferRow): StoredTransfer {
  return {
    id: row.id,
    fromAccountId: row.from_account_id,
    toAccountId: row.to_account_id,
    amountCents: toCents(row.amount_cents),
    occurredOn: row.occurred_on,
    kind: row.kind,
    note: row.note,
  };
}

function mapLeg(row: TransferLegRow): StoredTransferLeg {
  return {
    id: row.id,
    transferId: row.transfer_id,
    accountId: row.account_id,
    direction: row.direction,
    amountCents: toCents(row.amount_cents),
    occurredOn: row.occurred_on,
    description: row.description,
    detail: row.detail,
    source: row.source,
    isRefund: row.is_refund,
    categoryId: row.category_id,
  };
}

/** Translates Postgres errors into readable messages (no stack/DSN leak). */
function dbError(
  context: string,
  error: { code?: string | null; message: string },
): Error {
  switch (error.code) {
    case "23505":
      return new Error(`${context}: já existe uma perna para essa transferência.`);
    case "23503":
      return new Error(`${context}: conta inválida ou inexistente.`);
    case "23514":
      return new Error(`${context}: os dados violam uma regra da transferência.`);
    default:
      return new Error(`${context}: ${error.message}`);
  }
}

export function createSupabaseTransferWriteSource(): TransferWriteSource {
  return {
    async findAccount(ownerId, accountId) {
      const { data, error } = await supabaseAdmin
        .from("accounts")
        .select("id, kind, is_active")
        .eq("owner_id", ownerId)
        .eq("id", accountId)
        .maybeSingle();
      if (error) throw dbError("accounts", error);
      if (!data) return null;
      const row = data as {
        id: string;
        kind: TransferAccount["kind"];
        is_active: boolean;
      };
      return { id: row.id, kind: row.kind, isActive: row.is_active };
    },

    async createTransfer(ownerId, pair: TransferPair): Promise<StoredTransferPair> {
      const { data, error } = await supabaseAdmin.rpc("create_transfer", {
        p_from_account_id: pair.transfer.fromAccountId,
        p_to_account_id: pair.transfer.toAccountId,
        p_amount_cents: pair.transfer.amountCents,
        p_kind: pair.transfer.kind,
        p_occurred_on: pair.transfer.occurredOn,
        p_note: pair.transfer.note,
        p_owner_id: ownerId,
      });
      if (error) throw dbError("create_transfer", error);
      const header = (Array.isArray(data) ? data[0] : data) as
        | TransferRow
        | null
        | undefined;
      if (!header?.id) {
        throw new Error("create_transfer: resposta vazia do RPC create_transfer");
      }

      // Read back both legs persisted by the same RPC transaction.
      const { data: legRows, error: legError } = await supabaseAdmin
        .from("transactions")
        .select(LEG_COLUMNS)
        .eq("owner_id", ownerId)
        .eq("transfer_id", header.id);
      if (legError) throw dbError("create_transfer", legError);
      const legs = ((legRows ?? []) as TransferLegRow[]).map(mapLeg);
      const outLeg = legs.find((leg) => leg.direction === "out");
      const inLeg = legs.find((leg) => leg.direction === "in");
      if (legs.length !== 2 || !outLeg || !inLeg) {
        throw new Error(
          `create_transfer: par incompleto persistido para a transferência ${header.id} (${legs.length} perna(s))`,
        );
      }

      return { transfer: mapTransfer(header), legs: [outLeg, inLeg] };
    },
  };
}
