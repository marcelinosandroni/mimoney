import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { isAllowedEmail } from "@/lib/auth/allowlist";
import { loginRedirectPath } from "@/lib/auth/routes";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface ContasOwner {
  id: string;
  email: string;
}

/**
 * Local owner lookup for `/contas` (Supabase cookie session + single-user
 * allowlist). Memoized per request.
 */
export const getContasOwner = cache(async (): Promise<ContasOwner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const email = data.user.email ?? "";
  if (!isAllowedEmail(email, env.ALLOWED_EMAIL)) return null;

  return { id: data.user.id, email };
});

/** Like `getContasOwner`, but redirects to `/login` when signed out. */
export async function requireContasOwner(): Promise<ContasOwner> {
  const owner = await getContasOwner();
  if (!owner) redirect(loginRedirectPath("/contas"));
  return owner;
}
