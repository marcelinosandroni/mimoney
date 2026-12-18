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
}

export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  scope: ToolScope;
  inputSchema: ToolInputSchema;
  handler: (input: unknown, context: ToolContext) => Promise<CallToolResult>;
}

const tools: ToolDefinition[] = [];

/** Registers a tool. Duplicate names are a programming error. */
export function registerTool(tool: ToolDefinition): void {
  if (tools.some((existing) => existing.name === tool.name)) {
    throw new Error(`MCP tool already registered: ${tool.name}`);
  }
  tools.push(tool);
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
