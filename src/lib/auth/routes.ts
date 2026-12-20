/**
 * Route-guard helpers — pure so `proxy.ts`, the login page and the unit tests
 * share one definition of "internal route" and "safe post-login target".
 */

export const LOGIN_PATH = "/login";
export const HOME_PATH = "/";

/**
 * Routes that require a session in `proxy.ts`. `/` is gated by the page itself
 * (landing for visitors, dashboard + RLS read for the owner); everything in
 * the authenticated area is listed here so a new internal route cannot forget
 * the gate.
 */
const PROTECTED_PREFIXES = [
  "/app",
  "/lancamentos",
  "/previsao",
  "/salario",
  "/contas",
  "/importar",
  "/config",
  "/onboarding",
  "/assistente",
] as const;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Only same-origin absolute paths survive. `//evil.com`, `/\evil.com`,
 * control characters and the auth routes themselves fall back to HOME_PATH.
 */
export function safeNextPath(
  next: string | null | undefined,
  fallback: string = HOME_PATH,
): string {
  if (!next) {
    return fallback;
  }
  const value = next.trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return fallback;
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return fallback;
    }
  }
  const pathname = value.split(/[?#]/, 1)[0] ?? "";
  if (pathname === LOGIN_PATH || pathname.startsWith("/auth")) {
    return fallback;
  }
  return value;
}

/** `/login?next=<encoded original path + query>` for an unauthenticated hit. */
export function loginRedirectPath(pathname: string, search = ""): string {
  const target = safeNextPath(`${pathname}${search}`);
  return `${LOGIN_PATH}?next=${encodeURIComponent(target)}`;
}
