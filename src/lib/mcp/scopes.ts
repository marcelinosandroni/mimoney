/**
 * Scope rules for MCP tokens (plan §6.1 / §6.2).
 *
 * `read`  -> list/call read tools only.
 * `write` -> read + write tools.
 * `admin` -> reserved for CLI/UI rotation + audit; no extra MCP tools in this
 *            version, so it maps to read + write for tool access.
 *
 * Pure module (no I/O, no `server-only`) so the route handler, the stdio
 * entrypoint and tests share one definition.
 */

export const MCP_SCOPES = ["read", "write", "admin"] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

export type ToolScope = "read" | "write";

/** JSON-RPC error code returned with HTTP 403 when a token lacks scope. */
export const SCOPE_FORBIDDEN_ERROR_CODE = -32003;

const ALLOWED_TOOL_SCOPES: Record<McpScope, readonly ToolScope[]> = {
  read: ["read"],
  write: ["read", "write"],
  admin: ["read", "write"],
};

export function isMcpScope(value: unknown): value is McpScope {
  return typeof value === "string" && (MCP_SCOPES as readonly string[]).includes(value);
}

export function scopeAllows(tokenScope: McpScope, required: ToolScope): boolean {
  return ALLOWED_TOOL_SCOPES[tokenScope].includes(required);
}

export function allowedToolScopes(tokenScope: McpScope): readonly ToolScope[] {
  return ALLOWED_TOOL_SCOPES[tokenScope];
}
