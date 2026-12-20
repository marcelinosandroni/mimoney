import { createServerClient } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";
import { hasLoginEmail } from "@/lib/auth/login-email";
import { isProtectedPath, LOGIN_PATH, safeNextPath } from "@/lib/auth/routes";

/**
 * Network boundary. NOT a security boundary — see SDD/stacks/next.md §7.
 * Real authorization lives in the data layer (RLS `owner_id = auth.uid()` +
 * `requireOwner()` in actions and queries), closest to the database. This file
 * does the cheap UX gate: refresh the Supabase session cookie, bounce
 * unauthenticated visitors off internal routes to `/login`, and bounce an
 * already signed-in user off `/login` straight back into the app. Multiuser:
 * any authenticated e-mail is allowed in.
 *
 * Next.js 16 renamed `middleware.ts` to `proxy.ts`. A file named
 * `middleware.ts` is silently ignored at build time.
 */

/** Applied to EVERY response. Extracted so no branch can accidentally skip it. */
function withSecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return response;
}

function copyCookies(source: NextResponse, target: NextResponse): void {
  for (const cookie of source.cookies.getAll()) {
    target.cookies.set(cookie);
  }
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  // Defense in depth against CVE-2025-29927: a forged `x-middleware-subrequest`
  // made older Next versions skip this function entirely. Strip it so nothing
  // downstream can read a value that looks trusted.
  request.headers.delete("x-middleware-subrequest");
  request.headers.set("x-request-id", crypto.randomUUID());

  const { pathname, search } = request.nextUrl;
  let response = NextResponse.next({ request });

  const guardProtected = isProtectedPath(pathname);
  const guardLogin = pathname === LOGIN_PATH;
  if (!guardProtected && !guardLogin) {
    return withSecurityHeaders(response);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  let user: User | null = null;

  if (supabaseUrl && supabaseAnonKey) {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet, cacheHeaders) => {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
          for (const [key, value] of Object.entries(cacheHeaders)) {
            response.headers.set(key, value);
          }
        },
      },
    });

    const { data } = await supabase.auth.getUser();
    user = data.user;
  }

  const isOwner = user !== null && hasLoginEmail(user.email);

  if (guardProtected && !isOwner) {
    const url = request.nextUrl.clone();
    url.pathname = LOGIN_PATH;
    url.search = "";
    url.searchParams.set("next", `${pathname}${search}`);
    if (user && !isOwner) {
      url.searchParams.set("erro", "nao-autorizado");
    }
    const redirect = NextResponse.redirect(url);
    copyCookies(response, redirect);
    return withSecurityHeaders(redirect);
  }

  if (guardLogin && isOwner) {
    const target = safeNextPath(request.nextUrl.searchParams.get("next"));
    const redirect = NextResponse.redirect(new URL(target, request.nextUrl.origin));
    copyCookies(response, redirect);
    return withSecurityHeaders(redirect);
  }

  return withSecurityHeaders(response);
}

export const config = {
  matcher: ["/((?!_next|api|favicon.ico|.*\\..*).*)"],
};
