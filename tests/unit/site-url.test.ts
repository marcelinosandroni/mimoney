import { describe, expect, it } from "vitest";
import {
  buildAuthCallbackUrl,
  DEVELOPMENT_SITE_URL,
  LOCAL_DEV_SITE_URL,
  PRODUCTION_SITE_URL,
  resolveSiteUrl,
} from "@/lib/auth/site-url";

describe("resolveSiteUrl", () => {
  it("prefers NEXT_PUBLIC_SITE_URL over everything else", () => {
    expect(
      resolveSiteUrl({
        NEXT_PUBLIC_SITE_URL: "https://mimoney.marcelinosandroni.com/",
        VERCEL_ENV: "preview",
        NODE_ENV: "production",
      }),
    ).toBe("https://mimoney.marcelinosandroni.com");
  });

  it("maps Vercel production to the prod domain", () => {
    expect(resolveSiteUrl({ VERCEL_ENV: "production", NODE_ENV: "production" })).toBe(
      PRODUCTION_SITE_URL,
    );
    expect(PRODUCTION_SITE_URL).toBe("https://mimoney.marcelinosandroni.com");
  });

  it("maps Vercel preview/development to the dev domain, never localhost", () => {
    for (const vercelEnv of ["preview", "development"]) {
      const url = resolveSiteUrl({ VERCEL_ENV: vercelEnv, NODE_ENV: "production" });
      expect(url).toBe(DEVELOPMENT_SITE_URL);
      expect(url).not.toContain("localhost");
    }
    expect(DEVELOPMENT_SITE_URL).toBe("https://mimoney.dev.marcelinosandroni.com");
  });

  it("falls back to localhost only in local development outside Vercel", () => {
    expect(resolveSiteUrl({ NODE_ENV: "development" })).toBe(LOCAL_DEV_SITE_URL);
  });

  it("throws instead of silently defaulting to localhost outside local dev", () => {
    expect(() => resolveSiteUrl({ NODE_ENV: "production" })).toThrow(/Site URL/);
    expect(() => resolveSiteUrl({ NODE_ENV: "test" })).toThrow(/Site URL/);
  });
});

describe("buildAuthCallbackUrl", () => {
  it("builds `{base}/auth/callback?next=/` by default", () => {
    expect(buildAuthCallbackUrl(PRODUCTION_SITE_URL, "/")).toBe(
      "https://mimoney.marcelinosandroni.com/auth/callback?next=/",
    );
    expect(buildAuthCallbackUrl(`${DEVELOPMENT_SITE_URL}/`, null)).toBe(
      "https://mimoney.dev.marcelinosandroni.com/auth/callback?next=/",
    );
  });

  it("keeps deep next paths and rejects off-site targets", () => {
    expect(buildAuthCallbackUrl(PRODUCTION_SITE_URL, "/lancamentos?mes=12")).toBe(
      "https://mimoney.marcelinosandroni.com/auth/callback?next=%2Flancamentos%3Fmes%3D12",
    );
    expect(buildAuthCallbackUrl(PRODUCTION_SITE_URL, "//evil.com")).toBe(
      "https://mimoney.marcelinosandroni.com/auth/callback?next=/",
    );
  });
});
