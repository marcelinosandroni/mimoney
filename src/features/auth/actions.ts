"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { isAllowedEmail, normalizeEmail } from "@/lib/auth/allowlist";
import { LOGIN_PATH, safeNextPath } from "@/lib/auth/routes";
import { buildAuthCallbackUrl, resolveSiteUrl } from "@/lib/auth/site-url";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

export interface LoginActionState {
  status: "idle" | "sent" | "error";
  message?: string;
}

const EmailSchema = z.object({ email: z.email() });

/**
 * Public Server Action — every check happens here, never on the client.
 * Order: validation → allowlist → magic link. The allowlist is checked BEFORE
 * calling Supabase so a non-owner cannot even trigger an e-mail.
 */
export async function requestMagicLinkAction(
  _previous: LoginActionState,
  formData: FormData,
): Promise<LoginActionState> {
  const parsed = EmailSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { status: "error", message: "Informe um e-mail válido." };
  }

  const email = normalizeEmail(parsed.data.email);
  if (!isAllowedEmail(email, env.ALLOWED_EMAIL)) {
    return { status: "error", message: "Este e-mail não está autorizado a entrar." };
  }

  const rawNext = formData.get("next");
  const next = safeNextPath(typeof rawNext === "string" ? rawNext : null);
  const siteUrl = resolveSiteUrl({
    NEXT_PUBLIC_SITE_URL: env.NEXT_PUBLIC_SITE_URL,
    VERCEL_ENV: env.VERCEL_ENV,
    NODE_ENV: env.NODE_ENV,
  });

  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: buildAuthCallbackUrl(siteUrl, next),
        shouldCreateUser: true,
      },
    });

    if (error) {
      return {
        status: "error",
        message: "Não foi possível enviar o link agora. Tente novamente.",
      };
    }
  } catch {
    return {
      status: "error",
      message: "Não foi possível enviar o link agora. Tente novamente.",
    };
  }

  return {
    status: "sent",
    message: `Link enviado para ${email}. Confira a caixa de entrada e o spam.`,
  };
}

export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect(LOGIN_PATH);
}
