/**
 * Login e-mail helper — pure, no I/O.
 *
 * MiMoney is multi-user: any e-mail authenticated by Supabase Auth may enter
 * (magic link, `shouldCreateUser: true`). This helper only rejects a session
 * without a usable e-mail. Tenant isolation is NOT here — it lives in Postgres
 * RLS (`owner_id = auth.uid()`), which every table enforces.
 */
export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** True when the session carries a syntactically usable e-mail. */
export function hasLoginEmail(email: string | null | undefined): boolean {
  return EMAIL_RE.test(normalizeEmail(email));
}
