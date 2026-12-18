import "server-only";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/server/env";

/**
 * service_role client — server-only, bypasses RLS.
 *
 * Never import this from a component, a client module or anything that ships
 * to the browser. The anon key with RLS is the browser path; this one is for
 * server-side probes and jobs (SDD/stacks/supabase.md).
 */
export const supabaseAdmin = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: { autoRefreshToken: false, persistSession: false },
  },
);
