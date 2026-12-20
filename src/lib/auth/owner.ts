import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { hasLoginEmail } from "@/lib/auth/login-email";
import { loginRedirectPath } from "@/lib/auth/routes";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface Owner {
  id: string;
  email: string;
}

/**
 * The signed-in user (any authenticated e-mail), resolved from the Supabase
 * cookie session. Memoized per request (`cache`) so a page and its queries
 * share one auth lookup. Returns null when signed out. Tenant isolation is
 * enforced by RLS (`owner_id = auth.uid()`), not here.
 */
export const getOwner = cache(async (): Promise<Owner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  const email = data.user.email ?? "";
  if (!hasLoginEmail(email)) return null;
  return { id: data.user.id, email };
});

/** Like `getOwner`, but bounces to `/login` when nobody is signed in. */
export async function requireOwner(): Promise<Owner> {
  const owner = await getOwner();
  if (!owner) redirect(loginRedirectPath("/"));
  return owner;
}
