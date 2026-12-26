/**
 * In-memory sliding-window rate limiter for token-management mutations.
 *
 * Scope: one process (best-effort on serverless — each instance counts its
 * own window). Enough to stop a scripted loop from creating/revoking tokens
 * without bound; the DB (RLS + unique active name) remains the hard boundary.
 * Pure except for the module-level bucket map, so it is unit-testable.
 */

export interface RateLimitOptions {
  /** Max events allowed inside the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the oldest event leaves the window (0 when allowed). */
  retryAfterSeconds: number;
  remaining: number;
}

/** 10 token mutations (create/revoke) per owner every 5 minutes. */
export const TOKEN_MUTATION_LIMIT: RateLimitOptions = {
  limit: 10,
  windowMs: 5 * 60_000,
};

/** 120 MCP requests per token every 60 seconds (`/api/mcp`, P0-4). */
export const MCP_CALL_LIMIT: RateLimitOptions = {
  limit: 120,
  windowMs: 60_000,
};

const MAX_BUCKETS = 1000;

const buckets = new Map<string, number[]>();

function prune(key: string, now: number, windowMs: number): number[] {
  const kept = (buckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
  if (kept.length === 0) {
    buckets.delete(key);
  } else {
    buckets.set(key, kept);
  }
  return kept;
}

function evictIfNeeded(): void {
  if (buckets.size <= MAX_BUCKETS) return;
  const oldest = buckets.keys().next().value;
  if (oldest !== undefined) buckets.delete(oldest);
}

/** Records one event for `key` if the window still has room. */
export function checkRateLimit(
  key: string,
  options: RateLimitOptions = TOKEN_MUTATION_LIMIT,
  now: number = Date.now(),
): RateLimitResult {
  const windowMs = Math.max(1, options.windowMs);
  const limit = Math.max(1, options.limit);
  const recent = prune(key, now, windowMs);

  if (recent.length >= limit) {
    const oldest = recent[0] ?? now;
    const retryAfterMs = Math.max(0, oldest + windowMs - now);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      remaining: 0,
    };
  }

  evictIfNeeded();
  recent.push(now);
  buckets.set(key, recent);
  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, limit - recent.length),
  };
}

/** Test hook — clears every bucket. */
export function resetRateLimits(): void {
  buckets.clear();
}
