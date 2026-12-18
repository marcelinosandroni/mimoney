import "server-only";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import {
  type ClaimInput,
  type ClaimResult,
  type IdempotencyRecord,
  type IdempotencyStatus,
  type IdempotencyStore,
  parseStoredResult,
} from "./idempotency";

/**
 * Supabase-backed idempotency store for MCP write tools (TASK-4.1).
 *
 * Uses service_role (server-only): `mcp_idempotency` has no write policy for
 * authenticated/anon. `claim` inserts a `pending` row; the unique constraint
 * (owner_id, tool, idempotency_key) is the race arbiter — a duplicate insert
 * (Postgres 23505) is returned as `{kind:"exists"}` after re-reading the row.
 * `result` stores the exact CallToolResult JSON so retries replay it verbatim.
 */

const SELECT_COLUMNS =
  "id, tool, idempotency_key, request_hash, status, result, created_at";

interface IdempotencyRow {
  id: string;
  tool: string;
  idempotency_key: string;
  request_hash: string;
  status: string;
  result: unknown;
  created_at: string;
}

function toRecord(row: IdempotencyRow): IdempotencyRecord {
  const status: IdempotencyStatus = row.status === "done" ? "done" : "pending";
  return {
    id: String(row.id),
    tool: String(row.tool),
    idempotencyKey: String(row.idempotency_key),
    requestHash: String(row.request_hash),
    status,
    result: status === "done" ? parseStoredResult(row.result) : null,
    createdAt: String(row.created_at),
  };
}

function isUniqueViolation(error: { code?: string | null } | null): boolean {
  return error?.code === "23505";
}

export function createSupabaseIdempotencyStore(
  client: SupabaseClient = supabaseAdmin,
): IdempotencyStore {
  async function findByKey(
    ownerId: string,
    tool: string,
    key: string,
  ): Promise<IdempotencyRecord | null> {
    const { data, error } = await client
      .from("mcp_idempotency")
      .select(SELECT_COLUMNS)
      .eq("owner_id", ownerId)
      .eq("tool", tool)
      .eq("idempotency_key", key)
      .maybeSingle();
    if (error) {
      throw new Error(`mcp_idempotency lookup failed: ${error.message}`);
    }
    return data ? toRecord(data as unknown as IdempotencyRow) : null;
  }

  return {
    find: findByKey,

    async claim(input: ClaimInput): Promise<ClaimResult> {
      const { data, error } = await client
        .from("mcp_idempotency")
        .insert({
          owner_id: input.ownerId,
          token_id: input.tokenId,
          tool: input.tool,
          idempotency_key: input.idempotencyKey,
          request_hash: input.requestHash,
          status: "pending",
        })
        .select("id")
        .single();

      if (!error && data) {
        return { kind: "claimed", id: String((data as { id: string }).id) };
      }

      if (isUniqueViolation(error)) {
        const existing = await findByKey(input.ownerId, input.tool, input.idempotencyKey);
        if (existing) return { kind: "exists", record: existing };
      }

      throw new Error(
        `mcp_idempotency claim failed: ${error?.message ?? "unknown error"}`,
      );
    },

    async complete(id: string, result: CallToolResult): Promise<void> {
      const { error } = await client
        .from("mcp_idempotency")
        .update({
          status: "done",
          result: result as unknown as Record<string, unknown>,
          completed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("status", "pending");
      if (error) {
        throw new Error(`mcp_idempotency complete failed: ${error.message}`);
      }
    },

    async release(id: string): Promise<void> {
      const { error } = await client
        .from("mcp_idempotency")
        .delete()
        .eq("id", id)
        .eq("status", "pending");
      if (error) {
        throw new Error(`mcp_idempotency release failed: ${error.message}`);
      }
    },
  };
}

let defaultStore: IdempotencyStore | null = null;

/** Process-wide service_role store used by the write wrapper and HTTP preflight. */
export function getSupabaseIdempotencyStore(): IdempotencyStore {
  if (!defaultStore) {
    defaultStore = createSupabaseIdempotencyStore();
  }
  return defaultStore;
}
