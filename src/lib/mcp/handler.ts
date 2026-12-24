import "server-only";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { checkRateLimit, MCP_CALL_LIMIT } from "@/lib/server/rate-limit";
import { authenticateBearer } from "./auth";
import { findTool } from "./registry";
import { type McpScope, SCOPE_FORBIDDEN_ERROR_CODE, scopeAllows } from "./scopes";
import { createMcpServer } from "./server";
import {
  findWriteEnvelopeErrors,
  findWriteIdempotencyConflict,
  type IdempotencyLookup,
} from "./write";

/**
 * MCP Streamable HTTP dispatcher (stateless) for `/api/mcp`.
 *
 * Contract (plan §6.2):
 *   - Missing/invalid/revoked Bearer -> 401, empty of sensitive detail.
 *   - Valid token: POST carries JSON-RPC; the SDK transport replies JSON or SSE
 *     according to the request `Accept` header.
 *   - Insufficient scope on `tools/call` -> 403 with a JSON-RPC error body.
 *   - Stateless: no `Mcp-Session-Id`; GET/DELETE return 405 (no server-initiated
 *     stream, no session to close), which the spec allows for stateless servers.
 *   - Errors never leak stack traces, tokens or connection strings.
 */

const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** JSON-RPC error code used with HTTP 429 when the per-token budget is spent. */
export const RATE_LIMITED_ERROR_CODE = -32002;

const JSON_HEADERS = { "Content-Type": "application/json" } as const;
const NO_STORE = { "Cache-Control": "no-store" } as const;

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...NO_STORE, ...extraHeaders },
  });
}

function jsonRpcError(
  id: unknown,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function unauthorizedResponse(): Response {
  return jsonResponse({ error: "unauthorized" }, 401, {
    "WWW-Authenticate": 'Bearer realm="mimoney-mcp"',
  });
}

function unavailableResponse(): Response {
  return jsonResponse({ error: "service unavailable" }, 503);
}

function methodNotAllowedResponse(): Response {
  return jsonResponse(jsonRpcError(null, -32000, "Method not allowed."), 405, {
    Allow: "POST",
  });
}

interface ParsedMessage {
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function parseMessages(parsed: unknown): ParsedMessage[] {
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.filter(
    (item): item is ParsedMessage => typeof item === "object" && item !== null,
  );
}

/**
 * Checks every `tools/call` message against the token scope BEFORE the SDK
 * transport runs, so a forbidden call gets HTTP 403 (JSON-RPC error) instead
 * of a 200 envelope. Unknown tools fall through to the dispatcher (which
 * answers InvalidParams).
 */
function scopeViolation(
  parsed: unknown,
  scope: McpScope,
): Record<string, unknown> | null {
  const errors: Record<string, unknown>[] = [];
  for (const message of parseMessages(parsed)) {
    if (message.method !== "tools/call") continue;
    const params = message.params;
    if (typeof params !== "object" || params === null) continue;
    const toolName = (params as { name?: unknown }).name;
    if (typeof toolName !== "string") continue;
    const tool = findTool(toolName);
    if (!tool) continue;
    if (scopeAllows(scope, tool.scope)) continue;
    errors.push(
      jsonRpcError(
        message.id,
        SCOPE_FORBIDDEN_ERROR_CODE,
        `Forbidden: token scope '${scope}' cannot call ${tool.scope} tool '${tool.name}'`,
      ),
    );
  }
  if (errors.length === 0) return null;
  return Array.isArray(parsed)
    ? (errors as unknown as Record<string, unknown>)
    : (errors[0] ?? null);
}

export async function handleMcpRequest(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) {
    return auth.reason === "unavailable" ? unavailableResponse() : unauthorizedResponse();
  }

  // P0-4: 120 requests / 60 s per token, checked right after auth so unknown
  // or revoked tokens never consume a bucket. Window expires on its own
  // (sliding window) — no cleanup job needed; 429 carries Retry-After.
  const limit = checkRateLimit(`mcp-call:${auth.token.tokenId}`, MCP_CALL_LIMIT);
  if (!limit.allowed) {
    return jsonResponse(
      jsonRpcError(
        null,
        RATE_LIMITED_ERROR_CODE,
        `Rate limit exceeded: max ${MCP_CALL_LIMIT.limit} requests per ${Math.round(MCP_CALL_LIMIT.windowMs / 1000)}s per token.`,
      ),
      429,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  if (request.method !== "POST") {
    return methodNotAllowedResponse();
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return jsonResponse(jsonRpcError(null, -32000, "Payload too large."), 413);
  }

  let parsedBody: unknown;
  try {
    const raw = await request.text();
    if (raw.trim().length === 0) {
      return jsonResponse(jsonRpcError(null, -32700, "Parse error: empty body"), 400);
    }
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return jsonResponse(jsonRpcError(null, -32000, "Payload too large."), 413);
    }
    parsedBody = JSON.parse(raw);
  } catch {
    return jsonResponse(jsonRpcError(null, -32700, "Parse error: invalid JSON"), 400);
  }

  const violation = scopeViolation(parsedBody, auth.token.scope);
  if (violation) {
    return jsonResponse(violation, 403);
  }

  // TASK-4.1: a write call without a valid envelope (idempotency_key string
  // 8..128, boolean dry_run) answers HTTP 400 / JSON-RPC -32602 before the
  // transport executes it.
  const envelopeErrors = findWriteEnvelopeErrors(parsedBody, auth.token);
  if (envelopeErrors) {
    return jsonResponse(envelopeErrors, 400);
  }

  // TASK-4.1: a write call reusing an idempotency_key with a different payload
  // (or while still pending) answers HTTP 409 before the transport executes it.
  try {
    const lookup: IdempotencyLookup = async (ownerId, toolName, key) => {
      const { getSupabaseIdempotencyStore } = await import("./idempotency-sink");
      return getSupabaseIdempotencyStore().find(ownerId, toolName, key);
    };
    const conflict = await findWriteIdempotencyConflict(parsedBody, auth.token, lookup);
    if (conflict) {
      return jsonResponse(conflict, 409);
    }
  } catch (error) {
    // Never block a call on the preflight; the tool wrapper re-checks
    // idempotency and reports any store failure as a tool error.
    console.error(
      `mcp write preflight failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  const server = createMcpServer(auth.token);
  await server.connect(transport);

  const response = await transport.handleRequest(request, { parsedBody });
  if (!response) {
    return new Response(null, { status: 202, headers: { ...NO_STORE } });
  }
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}
