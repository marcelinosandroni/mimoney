import "server-only";

import { supabaseAdmin } from "@/lib/server/supabase/admin";
import { type AuditEntryInput, buildAuditRow } from "./audit";

/**
 * Writes ONE `audit_log` row per MCP tool call (TASK-3.5).
 *
 * Server-only + service_role: `audit_log` has no INSERT policy for
 * authenticated/anon (append-only from the app's perspective). The row is
 * already sanitized by `buildAuditRow` — no clear token, token hash, secret
 * or raw CSV ever reaches the insert. Throws on DB failure; the dispatcher
 * wrapper catches and logs so auditing never breaks the tool call itself.
 */
export async function recordToolCall(entry: AuditEntryInput): Promise<void> {
  const row = buildAuditRow(entry);

  // Snapshot the token name when the caller did not supply one (e.g. an
  // entrypoint that only carries tokenId/scope). Non-fatal if it fails.
  if (row.token_id !== null && row.token_name === null) {
    const { data } = await supabaseAdmin
      .from("mcp_tokens")
      .select("name")
      .eq("id", row.token_id)
      .maybeSingle();
    if (data && typeof data.name === "string") {
      row.token_name = data.name;
    }
  }

  const { error } = await supabaseAdmin.from("audit_log").insert(row);
  if (error) {
    throw new Error(`audit_log insert failed: ${error.message}`);
  }
}
