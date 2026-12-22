/**
 * Read side of the MCP audit trail (`audit_log`) for the owner-scoped
 * "últimos usos" view in `/config` and the CLI.
 *
 * The table is append-only and RLS-protected (`audit_log_owner_select`), so
 * the authenticated client only ever sees the owner's own rows. This helper
 * still filters by `owner_id` explicitly as defense in depth. Only metadata
 * columns are selected — never `params`/`result_summary` (raw-ish payloads)
 * and obviously never any token material (it is not stored there anyway).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isMcpScope, type McpScope } from "./scopes";

export const RECENT_AUDIT_LIMIT = 20;
export const RECENT_AUDIT_MAX = 50;

export interface McpAuditRow {
  id: number;
  ts: string;
  tokenId: string | null;
  tokenName: string | null;
  scope: McpScope | null;
  tool: string;
  ok: boolean;
  error: string | null;
  durationMs: number;
}

export type ListRecentAuditResult =
  | { ok: true; rows: McpAuditRow[] }
  | { ok: false; error: "db_error" };

/** Explicit metadata-only select list. */
export const AUDIT_COLUMNS =
  "id, ts, token_id, token_name, scope, tool, ok, error, duration_ms";

type RawAuditRow = {
  id: number | string;
  ts: string;
  token_id: string | null;
  token_name: string | null;
  scope: string | null;
  tool: string;
  ok: boolean;
  error: string | null;
  duration_ms: number | string | null;
};

export function mapAuditRow(raw: RawAuditRow): McpAuditRow {
  const duration = Number(raw.duration_ms);
  return {
    id: Number(raw.id),
    ts: String(raw.ts),
    tokenId: raw.token_id ? String(raw.token_id) : null,
    tokenName: raw.token_name ? String(raw.token_name) : null,
    scope: raw.scope && isMcpScope(raw.scope) ? raw.scope : null,
    tool: String(raw.tool),
    ok: raw.ok === true,
    error: raw.error ? String(raw.error) : null,
    durationMs: Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : 0,
  };
}

export function clampAuditLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return RECENT_AUDIT_LIMIT;
  return Math.min(RECENT_AUDIT_MAX, Math.max(1, Math.trunc(limit)));
}

/** Latest N tool calls for one owner, newest first. */
export async function listRecentAudit(
  client: SupabaseClient,
  ownerId: string,
  limit: number = RECENT_AUDIT_LIMIT,
): Promise<ListRecentAuditResult> {
  const { data, error } = await client
    .from("audit_log")
    .select(AUDIT_COLUMNS)
    .eq("owner_id", ownerId)
    .order("ts", { ascending: false })
    .limit(clampAuditLimit(limit));

  if (error) return { ok: false, error: "db_error" };
  return { ok: true, rows: ((data ?? []) as RawAuditRow[]).map(mapAuditRow) };
}
