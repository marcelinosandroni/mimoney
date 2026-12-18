import { connection } from "next/server";
import { handleMcpRequest } from "@/lib/mcp/handler";

/**
 * `/api/mcp` — MCP Streamable HTTP endpoint (stateless).
 *
 * Auth is Bearer-only (`Authorization: Bearer mm_...` hashed against
 * `mcp_tokens`); the Supabase web session cookie is irrelevant here. The
 * handler answers 401/503/405/400/403/413 and otherwise delegates to the MCP
 * SDK transport, which returns JSON or SSE depending on the `Accept` header.
 *
 * `connection()` opts every method into dynamic rendering: requests must hit
 * the live token table, never a build-time snapshot (`cacheComponents` is on,
 * so there is no `dynamic` or `runtime` export).
 */
async function handle(request: Request): Promise<Response> {
  await connection();
  return handleMcpRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handle(request);
}

export async function GET(request: Request): Promise<Response> {
  return handle(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handle(request);
}
