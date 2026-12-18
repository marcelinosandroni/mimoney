/**
 * MCP tool registry (single source for the HTTP route and the stdio entrypoint).
 *
 * TASK-3.3 registers the 5 read tools (`get_balance`, `list_transactions`,
 * `get_realized`, `get_forecast`, `list_bills`) from `./tools/register`;
 * TASK-4.x adds the write tools. Every tool declares its required scope here,
 * and the dispatcher enforces it before the handler runs.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpScope, ToolScope } from "./scopes";
import { scopeAllows } from "./scopes";
import { registerBuiltinTools } from "./tools/register";

/** JSON Schema object accepted by MCP `Tool.inputSchema`. */
export type ToolInputSchema = {
  type: "object";
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
};

export interface ToolContext {
  tokenId: string;
  ownerId: string;
  scope: McpScope;
  /** Snapshot of the token name for `audit_log.token_name` (optional). */
  tokenName?: string | null;
}

export interface WriteToolMeta {
  /**
   * Parses raw write input (envelope included) and returns the domain args
   * WITHOUT `idempotency_key` / `dry_run`, normalized by the tool's schema.
   * Used by the HTTP idempotency preflight so its payload hash matches the
   * wrapper's hash exactly.
   */
  parseArgs(input: unknown): { ok: true; args: Record<string, unknown> } | { ok: false };
}

export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  scope: ToolScope;
  inputSchema: ToolInputSchema;
  /** Present on write tools built by `buildWriteTool` (TASK-4.1). */
  write?: WriteToolMeta;
  handler: (input: unknown, context: ToolContext) => Promise<CallToolResult>;
}

const tools: ToolDefinition[] = [];

/**
 * Wraps a tool handler so every invocation writes exactly ONE `audit_log` row
 * (success or failure) — TASK-3.5, plan §6.2. `audit-sink` is imported lazily
 * and its failure is swallowed (logged only): auditing must never break a
 * tool call, and the pure registry stays importable in unit tests without
 * `server-only`/env.
 */
function audited(tool: ToolDefinition): ToolDefinition {
  const handler = tool.handler;
  return {
    ...tool,
    handler: async (input, context) => {
      const startedAt = Date.now();
      const dryRun =
        typeof input === "object" &&
        input !== null &&
        (input as Record<string, unknown>).dry_run === true;
      const rawIdempotencyKey =
        typeof input === "object" && input !== null
          ? (input as Record<string, unknown>).idempotency_key
          : undefined;
      const idempotencyKey =
        typeof rawIdempotencyKey === "string" ? rawIdempotencyKey : null;
      const record = async (
        ok: boolean,
        error: string | null,
        result?: unknown,
      ): Promise<void> => {
        // Unit tests run without Supabase env; skip the insert there.
        if (
          !process.env.NEXT_PUBLIC_SUPABASE_URL ||
          !process.env.SUPABASE_SERVICE_ROLE_KEY
        ) {
          return;
        }
        try {
          const { recordToolCall } = await import("./audit-sink");
          await recordToolCall({
            ownerId: context.ownerId,
            tokenId: context.tokenId,
            tokenName: context.tokenName ?? null,
            scope: context.scope,
            tool: tool.name,
            params: input,
            result,
            ok,
            error,
            dryRun,
            idempotencyKey,
            durationMs: Date.now() - startedAt,
          });
        } catch (auditError) {
          const message =
            auditError instanceof Error ? auditError.message : String(auditError);
          console.error(`mcp audit: failed to record ${tool.name}: ${message}`);
        }
      };

      try {
        const result = await handler(input, context);
        const toolFailed = result.isError === true;
        await record(
          !toolFailed,
          toolFailed ? resultErrorText(result) : null,
          toolFailed ? null : resultPayload(result),
        );
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await record(false, message, null);
        throw error;
      }
    },
  };
}

function resultErrorText(result: CallToolResult): string {
  const first = result.content.find((item) => item.type === "text");
  if (first && first.type === "text" && first.text.trim().length > 0) return first.text;
  return "tool returned isError";
}

/** Extracts the payload of a successful tool result for `result_summary`. */
function resultPayload(result: CallToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const first = result.content.find((item) => item.type === "text");
  if (first && first.type === "text" && first.text.trim().length > 0) {
    try {
      return JSON.parse(first.text);
    } catch {
      return { text: first.text };
    }
  }
  return null;
}

/** Registers a tool. Duplicate names are a programming error. */
export function registerTool(tool: ToolDefinition): void {
  if (tools.some((existing) => existing.name === tool.name)) {
    throw new Error(`MCP tool already registered: ${tool.name}`);
  }
  tools.push(audited(tool));
}

export function findTool(name: string): ToolDefinition | undefined {
  return tools.find((tool) => tool.name === name);
}

export function registeredToolNames(): string[] {
  return tools.map((tool) => tool.name);
}

export function listToolsForScope(scope: McpScope): ToolDefinition[] {
  return tools.filter((tool) => scopeAllows(scope, tool.scope));
}

/** Test-only reset of the in-memory registry. */
export function clearToolRegistry(): void {
  tools.length = 0;
}

// Self-registration at load time. `tools/register` only defines functions at
// module scope (the Supabase source is dynamically imported on first call), so
// the registry <-> register import cycle is safe.
registerBuiltinTools();
