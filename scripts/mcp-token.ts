#!/usr/bin/env node
/**
 * TASK-3.1 — MCP token CLI (`pnpm mcp:token <create|list|revoke>`).
 *
 * Security contract (plan §6.2):
 *   - `create` generates a random >=32-byte base64url token, prints it ONCE
 *     (clear text is never stored), and inserts only its sha256 hex digest.
 *   - `list` prints metadata only — never `token_hash`.
 *   - `revoke <id|prefix>` sets `revoked_at` (idempotent); matches an id, an
 *     id prefix or an exact active token name, and refuses ambiguous matches.
 *   - `audit [--limit N]` prints the latest MCP tool calls (`audit_log`
 *     metadata: ts, tool, token, scope, ok/error, duration) — parity with the
 *     "últimos usos" panel in `/config`.
 *   - Every command is owner-scoped (`--owner` / `MCP_TOKEN_OWNER_ID` /
 *     `mcp_owner_id()`); list/revoke/audit never cross owners.
 *   - All DB access goes through `@supabase/supabase-js` with the
 *     service_role key (loaded from the environment or `.env.local`).
 *
 * Env: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) + SUPABASE_SERVICE_ROLE_KEY.
 * Process env wins over `.env.local` so local runs can override at will.
 * Owner: --owner <uuid> or MCP_TOKEN_OWNER_ID, else public.mcp_owner_id().
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";

type Scope = "read" | "write" | "admin";

const SCOPES: readonly Scope[] = ["read", "write", "admin"];
const TOKEN_PREFIX = "mm_";
const TOKEN_BYTES = 32;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const env: Record<string, string> = { ...(process.env as Record<string, string>) };

function loadDotEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

function parseFlags(args: string[]): {
  flags: Record<string, string>;
  positional: string[];
} {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith("--")) fail(`missing value for --${key}`);
      flags[key] = next;
      i += 1;
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function getClient() {
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) fail("SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) is not set");
  if (!key) fail("SUPABASE_SERVICE_ROLE_KEY is not set");
  // Never print url/key; only surface sanitized error messages.
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function resolveOwnerId(flagOwner?: string): Promise<string> {
  const explicit = flagOwner || env.MCP_TOKEN_OWNER_ID;
  if (explicit) {
    if (!UUID_RE.test(explicit)) fail("owner id must be a UUID");
    return explicit;
  }
  const supabase = getClient();
  const { data, error } = await supabase.rpc("mcp_owner_id");
  if (error) fail(`could not resolve owner (${error.message}); pass --owner <uuid>`);
  if (!data || typeof data !== "string") {
    fail("no auth user matches the allowlisted owner e-mail; pass --owner <uuid>");
  }
  return data;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function fmtDate(value: string | null): string {
  if (!value) return "-";
  return value
    .replace("T", " ")
    .replace(/\.\d+Z?$/, "")
    .replace(/Z$/, "");
}

async function cmdCreate(flags: Record<string, string>): Promise<void> {
  const name = (flags.name || "").trim();
  const scope = (flags.scope || "").trim() as Scope;
  if (!name) fail("create requires --name <name>");
  if (!SCOPES.includes(scope)) {
    fail(`create requires --scope <${SCOPES.join("|")}>`);
  }

  const ownerId = await resolveOwnerId(flags.owner);
  const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  const tokenHash = sha256Hex(token);

  const supabase = getClient();
  const { data, error } = await supabase
    .from("mcp_tokens")
    .insert({ owner_id: ownerId, name, scope, token_hash: tokenHash })
    .select("id, name, scope, created_at")
    .single();

  if (error || !data) {
    fail(`insert failed: ${error?.message ?? "no row returned"}`);
  }

  console.log("Created MCP token (shown once — store it now):");
  console.log(`  id:     ${data.id}`);
  console.log(`  name:   ${data.name}`);
  console.log(`  scope:  ${data.scope}`);
  console.log(`  token:  ${token}`);
  console.log("Only the sha256 hash was stored in the database.");
}

async function cmdList(flags: Record<string, string>): Promise<void> {
  const ownerId = await resolveOwnerId(flags.owner);
  const supabase = getClient();
  // Explicit column list: token_hash is NEVER selected or printed.
  const { data, error } = await supabase
    .from("mcp_tokens")
    .select("id, name, scope, created_at, last_used_at, revoked_at")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });

  if (error) fail(`list failed: ${error.message}`);
  const rows = data ?? [];
  if (rows.length === 0) {
    console.log("No MCP tokens.");
    return;
  }

  console.log(
    "ID                                    NAME              SCOPE  CREATED               LAST USED             STATUS",
  );
  for (const row of rows) {
    const id = String(row.id).padEnd(37);
    const name = String(row.name).slice(0, 17).padEnd(17);
    const scope = String(row.scope).padEnd(6);
    const created = fmtDate(row.created_at).padEnd(21);
    const lastUsed = fmtDate(row.last_used_at).padEnd(21);
    const status = row.revoked_at ? `revoked ${fmtDate(row.revoked_at)}` : "active";
    console.log(`${id} ${name} ${scope} ${created} ${lastUsed} ${status}`);
  }
}

async function cmdRevoke(
  positional: string[],
  flags: Record<string, string>,
): Promise<void> {
  const needle = (positional[0] || "").trim();
  if (!needle) fail("revoke requires <id|prefix|name>");

  const ownerId = await resolveOwnerId(flags.owner);
  const supabase = getClient();
  const { data, error } = await supabase
    .from("mcp_tokens")
    .select("id, name, revoked_at")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });
  if (error) fail(`lookup failed: ${error.message}`);
  const rows = data ?? [];

  const needleLower = needle.toLowerCase();
  let matches = UUID_RE.test(needle)
    ? rows.filter((r) => String(r.id).toLowerCase() === needleLower)
    : rows.filter(
        (r) =>
          String(r.id).toLowerCase().startsWith(needleLower) || String(r.name) === needle,
      );

  if (matches.length === 0 && needle.length >= 4) {
    // Only consider revoked rows for an id-prefix match when nothing active matched.
    matches = rows.filter(
      (r) => !r.revoked_at && String(r.id).toLowerCase().startsWith(needleLower),
    );
  }
  if (matches.length === 0) fail(`no token matches '${needle}'`);
  if (matches.length > 1) {
    fail(
      `ambiguous '${needle}' matches ${matches.length} tokens: ${matches
        .map((r) => String(r.id))
        .join(", ")}`,
    );
  }

  const target = matches[0];
  if (!target) fail(`no token matches '${needle}'`);
  if (target.revoked_at) {
    console.log(
      `Token ${target.id} (${target.name}) was already revoked at ${fmtDate(target.revoked_at)}.`,
    );
    return;
  }

  const { data: updated, error: updateError } = await supabase
    .from("mcp_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", target.id)
    .eq("owner_id", ownerId)
    .is("revoked_at", null)
    .select("id, name, scope, revoked_at")
    .single();
  if (updateError || !updated) {
    fail(`revoke failed: ${updateError?.message ?? "no row updated"}`);
  }
  console.log(`Revoked token ${updated.id} (${updated.name}) at ${updated.revoked_at}.`);
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

async function cmdAudit(flags: Record<string, string>): Promise<void> {
  const rawLimit = Number(flags.limit ?? "20");
  const limit = Number.isFinite(rawLimit)
    ? Math.min(50, Math.max(1, Math.trunc(rawLimit)))
    : 20;
  const ownerId = await resolveOwnerId(flags.owner);
  const supabase = getClient();
  // Metadata only: never params/result_summary (summarized payloads).
  const { data, error } = await supabase
    .from("audit_log")
    .select("id, ts, token_name, scope, tool, ok, error, duration_ms")
    .eq("owner_id", ownerId)
    .order("ts", { ascending: false })
    .limit(limit);

  if (error) fail(`audit failed: ${error.message}`);
  const rows = data ?? [];
  if (rows.length === 0) {
    console.log("No MCP calls recorded yet.");
    return;
  }

  console.log(
    "WHEN (UTC)            TOOL                          TOKEN             SCOPE  RESULT  DURATION",
  );
  for (const row of rows) {
    const when = fmtDate(row.ts).padEnd(21);
    const tool = String(row.tool).slice(0, 29).padEnd(29);
    const token = String(row.token_name ?? "-")
      .slice(0, 17)
      .padEnd(17);
    const scope = String(row.scope ?? "-").padEnd(6);
    const result = row.ok
      ? "ok".padEnd(7)
      : `erro: ${String(row.error ?? "").slice(0, 40)}`;
    const duration = fmtDuration(Number(row.duration_ms) || 0);
    console.log(`${when} ${tool} ${token} ${scope} ${result} ${duration}`);
  }
}

function usage(): void {
  console.log(`Usage:
  pnpm mcp:token create --name <name> --scope <read|write|admin> [--owner <uuid>]
  pnpm mcp:token list [--owner <uuid>]
  pnpm mcp:token revoke <id|prefix|name> [--owner <uuid>]
  pnpm mcp:token audit [--limit 1..50] [--owner <uuid>]

Commands:
  create   Mint a token (printed once; only the sha256 hash is stored).
  list     List token metadata (name, scope, created, last used, status).
  revoke   Revoke by id, id prefix or exact name (sets revoked_at; keeps the row).
  audit    Latest MCP tool calls (audit_log metadata) for the owner.

Env: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) + SUPABASE_SERVICE_ROLE_KEY,
     optional MCP_TOKEN_OWNER_ID (or --owner <uuid>).`);
}

async function main(): Promise<void> {
  loadDotEnv(resolve(process.cwd(), ".env.local"));
  const [command, ...rest] = process.argv.slice(2);
  // `--help` anywhere (e.g. `audit --help`) prints usage instead of demanding a value.
  if (rest.includes("--help") || rest.includes("-h")) {
    usage();
    return;
  }
  const { flags, positional } = parseFlags(rest);

  switch (command) {
    case "create":
      await cmdCreate(flags);
      break;
    case "list":
      await cmdList(flags);
      break;
    case "revoke":
    case "remove":
      await cmdRevoke(positional, flags);
      break;
    case "audit":
    case "last-uses":
    case "recent":
      await cmdAudit(flags);
      break;
    case undefined:
    case "-h":
    case "--help":
    case "help":
      usage();
      break;
    default:
      usage();
      fail(`unknown command '${command}'`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  fail(message);
});
