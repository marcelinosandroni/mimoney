import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { findTool, listToolsForScope, type ToolContext } from "./registry";
import { SCOPE_FORBIDDEN_ERROR_CODE, scopeAllows } from "./scopes";

/**
 * Builds the per-request MCP server bound to an authenticated token.
 *
 * Stateless: a fresh Server + transport is created for every HTTP request, so
 * the token context (scope, owner) can never leak across calls. Listeners are
 * registered against the shared registry; the token scope filters `tools/list`
 * and is re-checked on every `tools/call`.
 */

export const MCP_SERVER_INFO = { name: "mimoney", version: "1.0.0" } as const;

function toMcpTool(tool: ReturnType<typeof listToolsForScope>[number]): Tool {
  return {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema: tool.inputSchema as Tool["inputSchema"],
    annotations: { readOnlyHint: tool.scope === "read" },
  };
}

export function createMcpServer(context: ToolContext): Server {
  const server = new Server(MCP_SERVER_INFO, {
    capabilities: { tools: {} },
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listToolsForScope(context.scope).map(toMcpTool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: input } = request.params;
    const tool = findTool(name);
    if (!tool) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
    }
    if (!scopeAllows(context.scope, tool.scope)) {
      throw new McpError(
        SCOPE_FORBIDDEN_ERROR_CODE,
        `Forbidden: token scope '${context.scope}' cannot call ${tool.scope} tool '${tool.name}'`,
      );
    }
    return tool.handler(input ?? {}, context);
  });

  return server;
}
