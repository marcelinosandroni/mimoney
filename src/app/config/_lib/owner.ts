import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { isAllowedEmail } from "@/lib/auth/allowlist";
import { loginRedirectPath } from "@/lib/auth/routes";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface ConfigOwner {
  id: string;
  email: string;
}

/**
 * Owner lookup for `/config` (Supabase cookie session + single-user allowlist),
 * memoized per request.
 */
export const getConfigOwner = cache(async (): Promise<ConfigOwner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const email = data.user.email ?? "";
  if (!isAllowedEmail(email, env.ALLOWED_EMAIL)) return null;

  return { id: data.user.id, email };
});

/** Like `getConfigOwner`, but redirects to `/login?next=/config` when signed out. */
export async function requireConfigOwner(): Promise<ConfigOwner> {
  const owner = await getConfigOwner();
  if (!owner) redirect(loginRedirectPath("/config"));
  return owner;
}
