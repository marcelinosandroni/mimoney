import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { isAllowedEmail } from "@/lib/auth/allowlist";
import { loginRedirectPath } from "@/lib/auth/routes";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface ImportarOwner {
  id: string;
  email: string;
}

/**
 * Local owner lookup for `/importar` (same rule as the rest of the app:
 * Supabase cookie session + single-user allowlist). Memoized per request.
 */
export const getImportarOwner = cache(async (): Promise<ImportarOwner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const email = data.user.email ?? "";
  if (!isAllowedEmail(email, env.ALLOWED_EMAIL)) return null;

  return { id: data.user.id, email };
});

/** Like `getImportarOwner`, but redirects to `/login` when signed out. */
export async function requireImportarOwner(): Promise<ImportarOwner> {
  const owner = await getImportarOwner();
  if (!owner) redirect(loginRedirectPath("/importar"));
  return owner;
}
