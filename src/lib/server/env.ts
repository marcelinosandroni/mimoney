import "server-only";
import { parseEnv } from "./env.schema.ts";

/**
 * Env, parsed once at module load. Anything wrong here throws at boot
 * instead of failing later in production with a confusing error.
 *
 * Imported by the root layout so `next build` and `next dev` both validate.
 */
export const env = parseEnv(process.env);

export type { Env } from "./env.schema.ts";
