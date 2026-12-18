/**
 * Single-user allowlist — pure, no I/O.
 *
 * The owner e-mail comes from `ALLOWED_EMAIL` (validated in env.schema.ts) and
 * is mirrored in `public.allowed_emails` for RLS (`public.is_owner()`). Login
 * checks the same value here so a non-owner never gets a magic link, and the
 * callback re-checks after the token is exchanged.
 */
export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isAllowedEmail(
  email: string | null | undefined,
  allowed: string | null | undefined,
): boolean {
  const owner = normalizeEmail(allowed);
  if (owner.length === 0) {
    return false;
  }
  return normalizeEmail(email) === owner;
}
