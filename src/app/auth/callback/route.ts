import type { EmailOtpType } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";
import { isAllowedEmail } from "@/lib/auth/allowlist";
import { LOGIN_PATH, safeNextPath } from "@/lib/auth/routes";
import { env } from "@/lib/server/env";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";

const OTP_TYPES = new Set<EmailOtpType>([
  "magiclink",
  "email",
  "signup",
  "recovery",
  "invite",
  "email_change",
]);

function loginError(request: NextRequest, code: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = LOGIN_PATH;
  url.search = "";
  url.searchParams.set("erro", code);
  return NextResponse.redirect(url);
}

/**
 * Magic-link landing. Supabase sends the browser here with `?code=` (PKCE) or
 * `token_hash`/`type` (cross-device template). Exchanges it for a cookie
 * session, then enforces the single-user allowlist BEFORE any redirect into
 * the app: a non-owner session is immediately signed out.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const otpType = searchParams.get("type");
  const next = safeNextPath(searchParams.get("next"));
  const supabase = await createSupabaseServerClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      return loginError(request, "link-invalido");
    }
  } else if (tokenHash && otpType && OTP_TYPES.has(otpType as EmailOtpType)) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: otpType as EmailOtpType,
    });
    if (error) {
      return loginError(request, "link-invalido");
    }
  } else {
    return loginError(request, "link-invalido");
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return loginError(request, "link-invalido");
  }

  if (!isAllowedEmail(user.email, env.ALLOWED_EMAIL)) {
    await supabase.auth.signOut();
    return loginError(request, "nao-autorizado");
  }

  return NextResponse.redirect(new URL(next, request.nextUrl.origin));
}
