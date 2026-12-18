/**
 * MCP token service — single place for token generation, hashing and lifecycle
 * (TASK-6.4, reuse of the `scripts/mcp-token.ts` logic for the /config UI).
 *
 * Security contract (plan §6.2):
 *   - `create` generates a random >=32-byte base64url token with the `mm_`
 *     prefix, returns the clear text ONCE and stores only its sha256 hex digest.
 *   - `list` returns metadata only — `token_hash` is never selected or exposed.
 *   - `revoke` sets `revoked_at` (idempotent); a revoked token fails auth with
 *     401 on the next /api/mcp call.
 *
 * The module is pure except for `createSupabaseTokenStore`; the store is bound
 * to an owner id so the service never has to trust an id from the form. No
 * `server-only` import: unit tests import the service directly with an
 * in-memory store.
 */

import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isMcpScope, type McpScope } from "./scopes";

export const TOKEN_PREFIX = "mm_";
export const TOKEN_BYTES = 32;
export const TOKEN_NAME_MAX = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_HASH_RE = /^[0-9a-f]{64}$/;

/** Metadata of a token row. Deliberately has no `tokenHash` field. */
export interface McpTokenRow {
  id: string;
  name: string;
  scope: McpScope;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateTokenInput {
  name: string;
  scope: McpScope;
}

export interface CreateTokenRecord {
  ownerId: string;
  name: string;
  scope: McpScope;
  tokenHash: string;
}

export type RevokeStoreResult =
  | { status: "revoked"; row: McpTokenRow }
  | { status: "already_revoked"; row: McpTokenRow }
  | { status: "not_found" };

/** Storage boundary — bound to one owner. Throws `TokenStoreError` on failure. */
export interface TokenStore {
  insert(input: CreateTokenRecord): Promise<McpTokenRow>;
  list(): Promise<McpTokenRow[]>;
  revoke(id: string, revokedAt: string): Promise<RevokeStoreResult>;
}

export type TokenStoreErrorCode = "name_taken" | "db_error";

export class TokenStoreError extends Error {
  readonly code: TokenStoreErrorCode;

  constructor(code: TokenStoreErrorCode, message?: string) {
    super(message ?? code);
    this.name = "TokenStoreError";
    this.code = code;
  }
}

export type TokenError =
  | "invalid_name"
  | "invalid_scope"
  | "invalid_id"
  | "name_taken"
  | "not_found"
  | "db_error";

export type CreateTokenResult =
  | { ok: true; token: string; row: McpTokenRow }
  | { ok: false; error: TokenError };

export type ListTokensResult =
  | { ok: true; rows: McpTokenRow[] }
  | { ok: false; error: TokenError };

export type RevokeTokenResult =
  | { ok: true; status: "revoked" | "already_revoked"; row: McpTokenRow }
  | { ok: false; error: TokenError };

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** `mm_` + 32 random bytes base64url (43 chars, no padding). */
export function generateMcpToken(): { token: string; tokenHash: string } {
  const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  return { token, tokenHash: sha256Hex(token) };
}

export function isTokenHash(value: string): boolean {
  return TOKEN_HASH_RE.test(value);
}

export function normalizeTokenName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/**
 * Creates a token: validates name/scope, generates the clear token, persists
 * ONLY the sha256 digest and returns the clear text once.
 */
export async function createToken(
  store: TokenStore,
  input: CreateTokenInput,
  ownerId: string,
): Promise<CreateTokenResult> {
  const name = normalizeTokenName(input.name);
  if (name.length === 0 || name.length > TOKEN_NAME_MAX) {
    return { ok: false, error: "invalid_name" };
  }
  if (!isMcpScope(input.scope)) {
    return { ok: false, error: "invalid_scope" };
  }

  const { token, tokenHash } = generateMcpToken();
  if (!isTokenHash(tokenHash)) {
    // sha256 hex is always 64 chars; this is a programming-error guard.
    return { ok: false, error: "db_error" };
  }

  try {
    const row = await store.insert({
      ownerId,
      name,
      scope: input.scope,
      tokenHash,
    });
    return { ok: true, token, row };
  } catch (error) {
    if (error instanceof TokenStoreError) {
      return {
        ok: false,
        error: error.code === "name_taken" ? "name_taken" : "db_error",
      };
    }
    return { ok: false, error: "db_error" };
  }
}

/** Lists token metadata. Never touches `token_hash`. */
export async function listTokens(store: TokenStore): Promise<ListTokensResult> {
  try {
    const rows = await store.list();
    return { ok: true, rows };
  } catch (error) {
    if (error instanceof TokenStoreError) return { ok: false, error: "db_error" };
    return { ok: false, error: "db_error" };
  }
}

/** Revokes a token by id (idempotent — never deletes). */
export async function revokeToken(
  store: TokenStore,
  id: string,
  now: Date = new Date(),
): Promise<RevokeTokenResult> {
  const trimmed = id.trim();
  if (!UUID_RE.test(trimmed)) {
    return { ok: false, error: "invalid_id" };
  }

  try {
    const result = await store.revoke(trimmed, now.toISOString());
    if (result.status === "not_found") {
      return { ok: false, error: "not_found" };
    }
    return { ok: true, status: result.status, row: result.row };
  } catch (error) {
    if (error instanceof TokenStoreError) return { ok: false, error: "db_error" };
    return { ok: false, error: "db_error" };
  }
}

// ------------------------------------------------------------ Supabase adapter

/** Explicit select list: `token_hash` is never read back. */
const TOKEN_COLUMNS = "id, name, scope, created_at, last_used_at, revoked_at";

type RawTokenRow = {
  id: string;
  name: string;
  scope: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

function mapRow(raw: RawTokenRow): McpTokenRow {
  return {
    id: String(raw.id),
    name: String(raw.name),
    scope: isMcpScope(raw.scope) ? raw.scope : "read",
    createdAt: String(raw.created_at),
    lastUsedAt: raw.last_used_at ? String(raw.last_used_at) : null,
    revokedAt: raw.revoked_at ? String(raw.revoked_at) : null,
  };
}

function isUniqueViolation(error: { code?: string | null }): boolean {
  return error.code === "23505";
}

/**
 * Adapts a Supabase client (the authenticated server client under RLS) to the
 * `TokenStore` interface, bound to one owner id. `mcp_tokens` allows owners to
 * manage their own rows via RLS.
 */
export function createSupabaseTokenStore(
  client: SupabaseClient,
  ownerId: string,
): TokenStore {
  return {
    async insert(input) {
      const { data, error } = await client
        .from("mcp_tokens")
        .insert({
          owner_id: input.ownerId,
          name: input.name,
          scope: input.scope,
          token_hash: input.tokenHash,
        })
        .select(TOKEN_COLUMNS)
        .single();

      if (error) {
        throw new TokenStoreError(
          isUniqueViolation(error) ? "name_taken" : "db_error",
          error.message,
        );
      }
      if (!data) throw new TokenStoreError("db_error", "no row returned");
      return mapRow(data as RawTokenRow);
    },

    async list() {
      const { data, error } = await client
        .from("mcp_tokens")
        .select(TOKEN_COLUMNS)
        .eq("owner_id", ownerId)
        .order("created_at", { ascending: false });

      if (error) throw new TokenStoreError("db_error", error.message);
      return ((data ?? []) as RawTokenRow[]).map(mapRow);
    },

    async revoke(id, revokedAt) {
      const { data, error } = await client
        .from("mcp_tokens")
        .update({ revoked_at: revokedAt })
        .eq("id", id)
        .eq("owner_id", ownerId)
        .is("revoked_at", null)
        .select(TOKEN_COLUMNS)
        .maybeSingle();

      if (error) throw new TokenStoreError("db_error", error.message);
      if (data) return { status: "revoked", row: mapRow(data as RawTokenRow) };

      const { data: existing, error: lookupError } = await client
        .from("mcp_tokens")
        .select(TOKEN_COLUMNS)
        .eq("id", id)
        .eq("owner_id", ownerId)
        .maybeSingle();

      if (lookupError) throw new TokenStoreError("db_error", lookupError.message);
      if (!existing) return { status: "not_found" };
      return {
        status: "already_revoked",
        row: mapRow(existing as RawTokenRow),
      };
    },
  };
}
