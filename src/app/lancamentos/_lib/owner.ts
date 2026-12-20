import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { hasLoginEmail } from "@/lib/auth/login-email";
import { loginRedirectPath } from "@/lib/auth/routes";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface LancamentosOwner {
  id: string;
  email: string;
}

/**
 * Local owner lookup for `/lancamentos` (same rule as the rest of the app: any
 * authenticated Supabase cookie session; RLS scopes the data). Memoized per
 * request.
 */
export const getLancamentosOwner = cache(async (): Promise<LancamentosOwner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const email = data.user.email ?? "";
  if (!hasLoginEmail(email)) return null;

  return { id: data.user.id, email };
});

/** Like `getLancamentosOwner`, but redirects to `/login` when signed out. */
export async function requireLancamentosOwner(): Promise<LancamentosOwner> {
  const owner = await getLancamentosOwner();
  if (!owner) redirect(loginRedirectPath("/lancamentos"));
  return owner;
}
