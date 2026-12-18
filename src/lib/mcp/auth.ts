import "server-only";

import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import { isMcpScope, type McpScope } from "./scopes";

/**
 * Bearer token authentication for /api/mcp (plan §6.2).
 *
 * Flow: `Authorization: Bearer mm_...` -> sha256 hex -> lookup in
 * `mcp_tokens` by `token_hash` -> active row (`revoked_at` null) -> touch
 * `last_used_at`. The clear token is never logged, stored or returned, and
 * every failure mode (missing header, bad format, unknown hash, revoked row)
 * collapses into the same opaque 401 at the HTTP layer.
 */

const BEARER_RE = /^Bearer[ ]+(\S+)$/i;
const TOKEN_RE = /^mm_[A-Za-z0-9_-]{16,512}$/;

export interface AuthToken {
  tokenId: string;
  ownerId: string;
  scope: McpScope;
  tokenName: string;
}

export type AuthResult =
  | { ok: true; token: AuthToken }
  | { ok: false; reason: "unauthorized" | "unavailable" };

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Extracts the raw bearer token or null when the header is absent/malformed. */
export function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = BEARER_RE.exec(header.trim());
  const token = match?.[1];
  if (!token || !TOKEN_RE.test(token)) return null;
  return token;
}

export async function authenticateBearer(request: Request): Promise<AuthResult> {
  const token = extractBearerToken(request.headers.get("authorization"));
  if (!token) return { ok: false, reason: "unauthorized" };

  const { data, error } = await supabaseAdmin
    .from("mcp_tokens")
    .select("id, owner_id, scope, name, revoked_at")
    .eq("token_hash", sha256Hex(token))
    .maybeSingle();

  if (error || !data) {
    return { ok: false, reason: error ? "unavailable" : "unauthorized" };
  }
  if (data.revoked_at !== null || !isMcpScope(data.scope)) {
    return { ok: false, reason: "unauthorized" };
  }

  // Touch last_used_at on every authenticated call. Non-fatal: a failed touch
  // must not turn a valid token into an outage.
  const { error: touchError } = await supabaseAdmin
    .from("mcp_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", data.id)
    .is("revoked_at", null);
  if (touchError) {
    console.error(`mcp auth: last_used_at update failed for token ${data.id}`);
  }

  return {
    ok: true,
    token: {
      tokenId: String(data.id),
      ownerId: String(data.owner_id),
      scope: data.scope,
      tokenName: String(data.name ?? ""),
    },
  };
}
