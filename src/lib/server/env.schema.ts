import { z } from "zod";

/**
 * Environment contract — parsed once at boot by `src/lib/server/env.ts`.
 *
 * Anything missing or malformed throws before the first request (and during
 * `next build`), instead of failing later with a confusing runtime error.
 * Never log the raw source: error messages name the variable only, never its
 * value. See `.env.example` and SDD/stacks/supabase.md.
 */
const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PUBLIC_SUPABASE_URL: z.url({
    error: "must be the Supabase project URL (https://<ref>.supabase.co)",
  }),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20, {
    error: "must be the Supabase anon key (Dashboard -> Project Settings -> API)",
  }),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20, {
    error: "must be the Supabase service_role key (server-only, never NEXT_PUBLIC_)",
  }),
  // Legacy: the original owner e-mail. Multiuser login accepts any
  // authenticated e-mail; this value is no longer required at runtime (kept
  // optional so existing deployments, e2e helpers and scripts keep working).
  ALLOWED_EMAIL: z
    .email({ error: "must be a valid owner email (legacy ALLOWED_EMAIL)" })
    .optional(),
  // Optional AI provider for the assistant (OpenAI-compatible chat completions).
  // Provider: `AI_PROVIDER=opencode-go|openai-compatible`; when unset,
  // OPENCODE_GO_API_KEY selects OpenCode Go and AI_API_KEY selects the generic
  // OpenAI-compatible endpoint. Without any key → deterministic rules engine.
  AI_PROVIDER: z.preprocess(
    emptyToUndefined,
    z
      .enum(["opencode-go", "openai-compatible"], {
        error: "must be opencode-go or openai-compatible",
      })
      .optional(),
  ),
  OPENCODE_GO_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  OPENCODE_GO_BASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .url({ error: "must be an absolute URL (e.g. https://opencode.ai/zen/go/v1)" })
      .optional(),
  ),
  OPENCODE_GO_REASONING_EFFORT: z.preprocess(
    emptyToUndefined,
    z.enum(["low", "high", "max", "none"]).optional(),
  ),
  // Generic OpenAI-compatible endpoint (AI_API_KEY + optional base URL/model).
  AI_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  AI_PROVIDER_BASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .url({ error: "must be an absolute URL (e.g. https://api.openai.com/v1)" })
      .optional(),
  ),
  AI_MODEL: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  // Canonical origin for auth redirects and metadata. Optional: the site-url
  // helper derives the environment default (Vercel or local dev) when unset.
  NEXT_PUBLIC_SITE_URL: z
    .url({
      error: "must be an absolute URL (e.g. https://mimoney.marcelinosandroni.com)",
    })
    .optional(),
  // Provided by Vercel at runtime (production | preview | development).
  VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validates a source (defaults to `process.env`). Throws a single readable
 * error listing every offending variable; never includes values.
 */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (result.success) {
    return result.data;
  }

  const details = result.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("\n");

  throw new Error(
    `Invalid environment variables:\n${details}\n\n` +
      "Copy .env.example to .env.local and fill in the missing/required values " +
      "(see SDD/stacks/supabase.md and .env.example).",
  );
}
