/**
 * Supabase-backed `TransferManageSource` for `list_transfers` and
 * `delete_transfer` (MIMONEY-MCP-04).
 *
 * Server-only: uses the service_role client, so EVERY query is explicitly
 * scoped by `owner_id` (the token's owner). Deletion reuses the existing
 * `public.delete_transfer(p_transfer_id uuid)` RPC (migration
 * 20261218121000_transfers.sql): it removes both legs + header in a single
 * transaction, and the deferred constraint trigger rejects any half-deleted
 * pair at COMMIT. Ownership is verified BEFORE the RPC because the RPC takes
 * only the transfer id and service_role bypasses RLS.
 */

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { TransferKind } from "@/lib/domain/transfers";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type { TransferManageSource, TransferWithLegs } from "./transfers";
import type { StoredTransfer, StoredTransferLeg } from "./write-transfers";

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

interface AccountRow {
  id: string;
  name: string;
}

const TRANSFER_COLUMNS =
  "id, from_account_id, to_account_id, amount_cents, occurred_on, kind, note";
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

function dbError(
  context: string,
  error: { code?: string | null; message: string },
): Error {
  return new Error(`${context}: ${error.message}${error.code ? ` (${error.code})` : ""}`);
}

export function createSupabaseTransferManageSource(
  client: SupabaseClient = supabaseAdmin,
): TransferManageSource {
  async function legsByTransfer(
    ownerId: string,
    transferIds: string[],
  ): Promise<Map<string, StoredTransferLeg[]>> {
    const map = new Map<string, StoredTransferLeg[]>();
    if (transferIds.length === 0) return map;
    const { data, error } = await client
      .from("transactions")
      .select(LEG_COLUMNS)
      .eq("owner_id", ownerId)
      .in("transfer_id", transferIds);
    if (error) throw dbError("transactions", error);
    for (const row of (data ?? []) as TransferLegRow[]) {
      const leg = mapLeg(row);
      const list = map.get(leg.transferId) ?? [];
      list.push(leg);
      map.set(leg.transferId, list);
    }
    return map;
  }

  async function accountNames(ownerId: string): Promise<Map<string, string>> {
    const { data, error } = await client
      .from("accounts")
      .select("id, name")
      .eq("owner_id", ownerId);
    if (error) throw dbError("accounts", error);
    return new Map(((data ?? []) as AccountRow[]).map((row) => [row.id, row.name]));
  }

  async function hydrate(
    ownerId: string,
    headers: TransferRow[],
  ): Promise<TransferWithLegs[]> {
    const ids = headers.map((header) => header.id);
    const [legs, names] = await Promise.all([
      legsByTransfer(ownerId, ids),
      accountNames(ownerId),
    ]);
    return headers.map((header) => {
      const transfer = mapTransfer(header);
      return {
        transfer,
        legs: legs.get(transfer.id) ?? [],
        fromAccountName: names.get(transfer.fromAccountId) ?? null,
        toAccountName: names.get(transfer.toAccountId) ?? null,
      };
    });
  }

  return {
    async listTransfers(ownerId) {
      const { data, error } = await client
        .from("transfers")
        .select(TRANSFER_COLUMNS)
        .eq("owner_id", ownerId)
        .order("occurred_on", { ascending: false });
      if (error) throw dbError("transfers", error);
      return hydrate(ownerId, (data ?? []) as TransferRow[]);
    },

    async getTransfer(ownerId, transferId) {
      const { data, error } = await client
        .from("transfers")
        .select(TRANSFER_COLUMNS)
        .eq("owner_id", ownerId)
        .eq("id", transferId)
        .maybeSingle();
      if (error) throw dbError("transfers", error);
      if (!data) return null;
      const [entry] = await hydrate(ownerId, [data as TransferRow]);
      return entry ?? null;
    },

    async deleteTransfer(ownerId, transferId) {
      // Ownership check before the RPC (service_role bypasses RLS).
      const { data: owned, error: ownedError } = await client
        .from("transfers")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("id", transferId)
        .maybeSingle();
      if (ownedError) throw dbError("transfers", ownedError);
      if (!owned) return false;

      const { data, error } = await client.rpc("delete_transfer", {
        p_transfer_id: transferId,
      });
      if (error) throw dbError("delete_transfer", error);
      return data === true;
    },
  };
}
