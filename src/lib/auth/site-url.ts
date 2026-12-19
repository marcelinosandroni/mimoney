/**
 * Canonical site origin per environment — single source of truth for the
 * magic-link callback URL and anywhere else that needs an absolute origin.
 *
 * Resolution order:
 *   1. `NEXT_PUBLIC_SITE_URL` when set (explicit per-environment config).
 *   2. Vercel runtime (`VERCEL_ENV`): production → prod domain; preview /
 *      development → dev domain.
 *   3. Local fallback only outside Vercel and only when `NODE_ENV` is
 *      `development` → http://localhost:3000.
 *
 * Never hardcode localhost for deployed environments.
 */

import { safeNextPath } from "./routes";

export const PRODUCTION_SITE_URL = "https://mimoney.marcelinosandroni.com";
export const DEVELOPMENT_SITE_URL = "https://mimoney.dev.marcelinosandroni.com";
export const LOCAL_DEV_SITE_URL = "http://localhost:3000";

export interface SiteUrlEnv {
  NEXT_PUBLIC_SITE_URL?: string | undefined;
  VERCEL_ENV?: string | undefined;
  NODE_ENV?: string | undefined;
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

export function resolveSiteUrl(source: SiteUrlEnv): string {
  const configured = source.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) {
    return trimTrailingSlashes(configured);
  }

  const vercelEnv = source.VERCEL_ENV?.trim();
  if (vercelEnv) {
    return vercelEnv === "production" ? PRODUCTION_SITE_URL : DEVELOPMENT_SITE_URL;
  }

  if (source.NODE_ENV === "development") {
    return LOCAL_DEV_SITE_URL;
  }

  throw new Error(
    "Site URL not configured: set NEXT_PUBLIC_SITE_URL or run on Vercel (VERCEL_ENV).",
  );
}

/** `{base}/auth/callback?next=<safe path>` — e.g. `.../auth/callback?next=/`. */
export function buildAuthCallbackUrl(base: string, next?: string | null): string {
  const target = safeNextPath(next);
  const encoded = target === "/" ? "/" : encodeURIComponent(target);
  return `${trimTrailingSlashes(base)}/auth/callback?next=${encoded}`;
}
