import type { SupabaseClient } from "@supabase/supabase-js";

export type HealthStatus = "ok" | "error";

/** Only `rpc` is needed — lets tests pass a fake without a network. */
type RpcClient = Pick<SupabaseClient, "rpc">;

/**
 * Pings Postgres through the `health_check` RPC (supabase/migrations).
 * Never throws: a broken database must answer the probe with 503, not crash
 * the route. The error itself is not echoed — no connection strings or keys
 * in the response (plan §6 MCP security rules).
 */
export async function checkDatabase(client: RpcClient): Promise<HealthStatus> {
  try {
    const { data, error } = await client.rpc("health_check");
    return !error && data === "ok" ? "ok" : "error";
  } catch {
    return "error";
  }
}

/** 200 {"db":"ok"} when the database answers; 503 {"db":"error"} otherwise. */
export function healthResponse(db: HealthStatus): {
  status: number;
  body: { db: HealthStatus };
} {
  return { status: db === "ok" ? 200 : 503, body: { db } };
}
