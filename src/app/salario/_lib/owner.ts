import "server-only";

import { redirect } from "next/navigation";
import { isAllowedEmail } from "@/lib/auth/allowlist";
import { loginRedirectPath } from "@/lib/auth/routes";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface SalarioOwner {
  id: string;
  email: string;
}

/**
 * Owner lookup for `/salario` (same rule as the rest of the app: Supabase
 * cookie session + single-user allowlist). Redirects to `/login` remembering
 * the original path when signed out.
 */
export async function requireSalarioOwner(): Promise<SalarioOwner> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  const email = data.user?.email ?? "";
  if (error || !data.user || !isAllowedEmail(email, env.ALLOWED_EMAIL)) {
    redirect(loginRedirectPath("/salario"));
  }
  return { id: data.user.id, email };
}
