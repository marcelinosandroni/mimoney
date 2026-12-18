import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { isAllowedEmail } from "@/lib/auth/allowlist";
import { loginRedirectPath } from "@/lib/auth/routes";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface Owner {
  id: string;
  email: string;
}

/**
 * The single owner, resolved from the Supabase cookie session and checked
 * against the allowlist. Memoized per request (`cache`) so a page and its
 * queries share one auth lookup. Returns null when signed out or not allowed.
 */
export const getOwner = cache(async (): Promise<Owner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  const email = data.user.email ?? "";
  if (!isAllowedEmail(email, env.ALLOWED_EMAIL)) return null;
  return { id: data.user.id, email };
});

/** Like `getOwner`, but bounces to `/login` when nobody is signed in. */
export async function requireOwner(): Promise<Owner> {
  const owner = await getOwner();
  if (!owner) redirect(loginRedirectPath("/"));
  return owner;
}
