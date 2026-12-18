import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { isAllowedEmail } from "@/lib/auth/allowlist";
import { loginRedirectPath } from "@/lib/auth/routes";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface LancamentosOwner {
  id: string;
  email: string;
}

/**
 * Local owner lookup for `/lancamentos` (same rule as the rest of the app:
 * Supabase cookie session + single-user allowlist). Memoized per request.
 */
export const getLancamentosOwner = cache(async (): Promise<LancamentosOwner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const email = data.user.email ?? "";
  if (!isAllowedEmail(email, env.ALLOWED_EMAIL)) return null;

  return { id: data.user.id, email };
});

/** Like `getLancamentosOwner`, but redirects to `/login` when signed out. */
export async function requireLancamentosOwner(): Promise<LancamentosOwner> {
  const owner = await getLancamentosOwner();
  if (!owner) redirect(loginRedirectPath("/lancamentos"));
  return owner;
}
