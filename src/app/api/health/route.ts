import { connection } from "next/server";
import { checkDatabase, healthResponse } from "@/lib/server/health";
import { supabaseAdmin } from "@/lib/server/supabase/admin";

/**
 * GET /api/health — liveness of the app AND the database.
 *
 * 200 {"db":"ok"}   when Postgres answers the `health_check` RPC
 * 503 {"db":"error"} when it does not (never leaks the underlying error)
 *
 * `connection()` opts the handler into dynamic rendering: with
 * `cacheComponents` there is no `dynamic`/`revalidate`, and this probe must
 * hit the live database on every request, never a build-time snapshot.
 */
export async function GET(): Promise<Response> {
  await connection();

  const { status, body } = healthResponse(await checkDatabase(supabaseAdmin));

  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
