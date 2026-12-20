import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { hasLoginEmail } from "@/lib/auth/login-email";
import { loginRedirectPath } from "@/lib/auth/routes";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface ContasOwner {
  id: string;
  email: string;
}

/**
 * Local owner lookup for `/contas` (any authenticated Supabase cookie session;
 * RLS scopes the data). Memoized per request.
 */
export const getContasOwner = cache(async (): Promise<ContasOwner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const email = data.user.email ?? "";
  if (!hasLoginEmail(email)) return null;

  return { id: data.user.id, email };
});

/** Like `getContasOwner`, but redirects to `/login` when signed out. */
export async function requireContasOwner(): Promise<ContasOwner> {
  const owner = await getContasOwner();
  if (!owner) redirect(loginRedirectPath("/contas"));
  return owner;
}
