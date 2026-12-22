import { connection } from "next/server";
import { getOwner } from "@/lib/auth/owner";
import { createSupabaseTokenStore } from "@/lib/mcp/token-service";
import {
  handleCreateToken,
  handleListTokens,
  type TokensApiDeps,
} from "@/lib/mcp/tokens-api";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

/**
 * `/api/mcp/tokens` — JSON session API for MCP token management.
 *
 * 401 without a Supabase session cookie (the web MCP endpoint `/api/mcp` is
 * Bearer-only and unrelated); every call is owner-scoped by RLS + the store.
 * `connection()` opts into dynamic rendering (`cacheComponents` is on).
 */

async function resolveDeps(): Promise<TokensApiDeps> {
  const supabase = await createSupabaseServerClient();
  return {
    getOwner: async () => {
      const owner = await getOwner();
      return owner ? { id: owner.id } : null;
    },
    createStore: (ownerId) => createSupabaseTokenStore(supabase, ownerId),
  };
}

export async function GET(): Promise<Response> {
  await connection();
  return handleListTokens(await resolveDeps());
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  return handleCreateToken(request, await resolveDeps());
}
