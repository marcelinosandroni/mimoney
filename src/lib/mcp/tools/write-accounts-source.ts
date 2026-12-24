/**
 * Supabase-backed `AccountWriteSource` for the MCP account tools
 * (MIMONEY-MCP-02). Server-only: service_role client, EVERY query filtered by
 * `owner_id` (the token's owner). No business rule lives here — only row
 * mapping and persistence.
 */

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type {
  AccountLinkedCounts,
  AccountWriteSource,
  StoredAccount,
} from "./write-accounts";

interface AccountRow {
  id: string;
  name: string;
  kind: StoredAccount["kind"];
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number | string;
  is_active: boolean;
}

const ACCOUNT_COLUMNS =
  "id, name, kind, usable, outside_balance, opening_cents, is_active";

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function toAccount(row: AccountRow): StoredAccount {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    usable: row.usable,
    outsideBalance: row.outside_balance,
    openingCents: toCents(row.opening_cents),
    isActive: row.is_active,
  };
}

function dbError(label: string, error: { code?: string | null; message: string }): Error {
  return new Error(`${label}: ${error.message}${error.code ? ` (${error.code})` : ""}`);
}

export function createSupabaseAccountWriteSource(
  client: SupabaseClient = supabaseAdmin,
): AccountWriteSource {
  return {
    async accounts(ownerId) {
      const { data, error } = await client
        .from("accounts")
        .select(ACCOUNT_COLUMNS)
        .eq("owner_id", ownerId)
        .order("name");
      if (error) throw dbError("accounts", error);
      return ((data ?? []) as AccountRow[]).map(toAccount);
    },

    async getAccount(ownerId, accountId) {
      const { data, error } = await client
        .from("accounts")
        .select(ACCOUNT_COLUMNS)
        .eq("owner_id", ownerId)
        .eq("id", accountId)
        .maybeSingle();
      if (error) throw dbError("accounts", error);
      return data ? toAccount(data as unknown as AccountRow) : null;
    },

    async insertAccount(ownerId, account) {
      const { error } = await client.from("accounts").insert({
        owner_id: ownerId,
        id: account.id,
        name: account.name,
        kind: account.kind,
        usable: account.usable,
        outside_balance: account.outsideBalance,
        opening_cents: account.openingCents,
        is_active: account.isActive,
      });
      if (error) throw dbError("insert accounts", error);
    },

    async updateAccount(ownerId, account) {
      const { data, error } = await client
        .from("accounts")
        .update({
          name: account.name,
          kind: account.kind,
          usable: account.usable,
          outside_balance: account.outsideBalance,
          opening_cents: account.openingCents,
        })
        .eq("owner_id", ownerId)
        .eq("id", account.id)
        .select("id")
        .maybeSingle();
      if (error) throw dbError("update accounts", error);
      if (!data) throw new Error(`account ${account.id} não encontrada para atualizar`);
    },

    async countLinked(ownerId, accountId) {
      const [txnRes, fromRes, toRes] = await Promise.all([
        client
          .from("transactions")
          .select("id")
          .eq("owner_id", ownerId)
          .eq("account_id", accountId),
        client
          .from("transfers")
          .select("id")
          .eq("owner_id", ownerId)
          .eq("from_account_id", accountId),
        client
          .from("transfers")
          .select("id")
          .eq("owner_id", ownerId)
          .eq("to_account_id", accountId),
      ]);
      if (txnRes.error) throw dbError("transactions by account", txnRes.error);
      if (fromRes.error) throw dbError("transfers from account", fromRes.error);
      if (toRes.error) throw dbError("transfers to account", toRes.error);
      const fromCount = ((fromRes.data ?? []) as { id: string }[]).length;
      const toCount = ((toRes.data ?? []) as { id: string }[]).length;
      const counts: AccountLinkedCounts = {
        transactions: ((txnRes.data ?? []) as { id: string }[]).length,
        transfers: fromCount + toCount,
      };
      return counts;
    },

    async deleteAccount(ownerId, accountId) {
      const { data, error } = await client
        .from("accounts")
        .delete()
        .eq("owner_id", ownerId)
        .eq("id", accountId)
        .select("id")
        .maybeSingle();
      if (error) throw dbError("delete accounts", error);
      if (!data) throw new Error(`account ${accountId} não encontrada para excluir`);
    },
  };
}
