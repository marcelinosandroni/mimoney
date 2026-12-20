import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { envSchema, parseEnv } from "@/lib/server/env.schema";

const validEnv = {
  NODE_ENV: "test",
  NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklm.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb-anon-key-0123456789abcdef",
  SUPABASE_SERVICE_ROLE_KEY: "sb-service-role-key-0123456789abcdef",
};

describe("envSchema", () => {
  it("accepts a valid environment and defaults NODE_ENV", () => {
    const parsed = parseEnv({
      NEXT_PUBLIC_SUPABASE_URL: validEnv.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: validEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: validEnv.SUPABASE_SERVICE_ROLE_KEY,
    });
    expect(parsed.NODE_ENV).toBe("development");
    expect(parsed.ALLOWED_EMAIL).toBeUndefined();
    expect(parsed.NEXT_PUBLIC_SITE_URL).toBeUndefined();
  });

  it("accepts a valid environment with all fields", () => {
    expect(
      envSchema.safeParse({
        ...validEnv,
        NEXT_PUBLIC_SITE_URL: "https://mimoney.marcelinosandroni.com",
      }).success,
    ).toBe(true);
  });

  it("rejects missing required variables and names every one of them", () => {
    expect(() => parseEnv({ NODE_ENV: "test" })).toThrowError(/NEXT_PUBLIC_SUPABASE_URL/);
    expect(() => parseEnv({ NODE_ENV: "test" })).toThrowError(
      /NEXT_PUBLIC_SUPABASE_ANON_KEY/,
    );
    expect(() => parseEnv({ NODE_ENV: "test" })).toThrowError(
      /SUPABASE_SERVICE_ROLE_KEY/,
    );
    expect(() => parseEnv({ NODE_ENV: "test" })).toThrowError(/\.env\.example/);
  });

  it("treats ALLOWED_EMAIL as optional legacy (multiuser)", () => {
    const parsed = parseEnv({
      NEXT_PUBLIC_SUPABASE_URL: validEnv.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: validEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: validEnv.SUPABASE_SERVICE_ROLE_KEY,
    });
    expect(parsed.ALLOWED_EMAIL).toBeUndefined();
  });

  it("rejects malformed values with the variable name", () => {
    const bad = {
      ...validEnv,
      NEXT_PUBLIC_SUPABASE_URL: "not-a-url",
      ALLOWED_EMAIL: "not-an-email",
    };
    expect(() => parseEnv(bad)).toThrowError(
      /NEXT_PUBLIC_SUPABASE_URL: must be the Supabase project URL/,
    );
    expect(() => parseEnv(bad)).toThrowError(
      /ALLOWED_EMAIL: must be a valid owner email/,
    );
  });

  it("never leaks secret values in the error message", () => {
    const secret = "super-secret-service-role-value";
    const bad = {
      ...validEnv,
      SUPABASE_SERVICE_ROLE_KEY: "short",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: secret,
    };
    // anon key is valid length; make another field fail to trigger the throw
    bad.NEXT_PUBLIC_SUPABASE_URL = "not-a-url";
    let message = "";
    try {
      parseEnv(bad);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(message).not.toContain(secret);
  });
});

describe("boot validation (src/lib/server/env.ts)", () => {
  const envModule = fileURLToPath(
    new URL("../../src/lib/server/env.ts", import.meta.url),
  );

  // `server-only` resolves to a thrower in Node; the react-server condition
  // mirrors the Server Component runtime so the real module loads.
  function boot(env: Record<string, string>) {
    return spawnSync(process.execPath, ["--conditions=react-server", envModule], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
    });
  }

  it("exits non-zero with a clear error when required env is missing", () => {
    const result = boot({});
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}${result.stdout}`).toContain("Invalid environment variables");
    expect(`${result.stderr}${result.stdout}`).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(`${result.stderr}${result.stdout}`).toContain(".env.example");
  });

  it("loads cleanly when required env is present", () => {
    const result = boot(validEnv);
    expect(result.status).toBe(0);
  });
});
