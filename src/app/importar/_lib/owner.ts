import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { hasLoginEmail } from "@/lib/auth/login-email";
import { loginRedirectPath } from "@/lib/auth/routes";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface ImportarOwner {
  id: string;
  email: string;
}

/**
 * Local owner lookup for `/importar` (same rule as the rest of the app: any
 * authenticated Supabase cookie session; RLS scopes the data). Memoized per
 * request.
 */
export const getImportarOwner = cache(async (): Promise<ImportarOwner | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const email = data.user.email ?? "";
  if (!hasLoginEmail(email)) return null;

  return { id: data.user.id, email };
});

/** Like `getImportarOwner`, but redirects to `/login` when signed out. */
export async function requireImportarOwner(): Promise<ImportarOwner> {
  const owner = await getImportarOwner();
  if (!owner) redirect(loginRedirectPath("/importar"));
  return owner;
}
