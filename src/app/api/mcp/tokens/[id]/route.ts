import { connection } from "next/server";
import { getOwner } from "@/lib/auth/owner";
import { createSupabaseTokenStore } from "@/lib/mcp/token-service";
import { handleRevokeToken, type TokensApiDeps } from "@/lib/mcp/tokens-api";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

/**
 * `DELETE /api/mcp/tokens/<id>` — revokes one of the signed-in owner's tokens
 * (idempotent; sets `revoked_at`, never deletes). 401 without session, 404 when
 * the id does not belong to the owner.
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

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();
  const { id } = await context.params;
  return handleRevokeToken(request, id, await resolveDeps());
}
