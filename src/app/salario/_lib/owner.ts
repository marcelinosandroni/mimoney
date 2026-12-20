import "server-only";

import { redirect } from "next/navigation";
import { hasLoginEmail } from "@/lib/auth/login-email";
import { loginRedirectPath } from "@/lib/auth/routes";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface SalarioOwner {
  id: string;
  email: string;
}

/**
 * Owner lookup for `/salario` (same rule as the rest of the app: any
 * authenticated Supabase cookie session; RLS scopes the data). Redirects to
 * `/login` remembering the original path when signed out.
 */
export async function requireSalarioOwner(): Promise<SalarioOwner> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  const email = data.user?.email ?? "";
  if (error || !data.user || !hasLoginEmail(email)) {
    redirect(loginRedirectPath("/salario"));
  }
  return { id: data.user.id, email };
}
