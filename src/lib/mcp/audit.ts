/**
 * MCP audit trail — pure contract + sanitizer (TASK-3.5, plan §4.1 / §6.2).
 *
 * No I/O here so the sanitizer is unit-testable without Supabase. The actual
 * INSERT lives in `./audit-sink.ts` (server-only, service_role) and is invoked
 * by the dispatcher wrapper in `./registry.ts`.
 *
 * Sanitizer rules (never persist secrets, clear tokens or raw CSV):
 *   - Credential-looking keys (`token`, `secret`, `key`, `password`,
 *     `authorization`, `credential`) are replaced with `[REDACTED]`.
 *   - `csv_base64` is always dropped (`[OMITTED]`); a `content` string longer
 *     than the string limit is replaced with its length (`[OMITTED n chars]`).
 *   - Every string is scrubbed of bearer/mm_ tokens and truncated to 200 chars.
 *   - Arrays are capped (20 items) and recursion depth is capped (6 levels),
 *     so a huge or circular payload can never bloat the row or loop forever.
 */

export const MAX_STRING_LENGTH = 200;
export const MAX_ERROR_LENGTH = 500;
export const MAX_ARRAY_ITEMS = 20;
export const MAX_DEPTH = 6;
export const MAX_RESULT_LENGTH = 1500;
export const MAX_RESULT_FIELD_LENGTH = 200;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

export const REDACTED = "[REDACTED]";
export const OMITTED = "[OMITTED]";

const SENSITIVE_KEY_RE = /(token|secret|key|password|authorization|credential)/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const MCP_TOKEN_RE = /\bmm_[A-Za-z0-9_-]{16,}\b/g;

/** Scrubs bearer/mm_ tokens from free text and truncates to `max` characters. */
export function scrubText(value: string, max: number = MAX_STRING_LENGTH): string {
  const scrubbed = value
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(MCP_TOKEN_RE, REDACTED);
  if (scrubbed.length <= max) return scrubbed;
  if (max <= 3) return scrubbed.slice(0, Math.max(0, max));
  return `${scrubbed.slice(0, max - 3)}...`;
}

/** Truncates a string to `max` chars, appending `...` when shortened. */
export function truncateString(value: string, max: number = MAX_STRING_LENGTH): string {
  if (value.length <= max) return value;
  if (max <= 3) return value.slice(0, Math.max(0, max));
  return `${value.slice(0, max - 3)}...`;
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return "[TRUNCATED_DEPTH]";

  if (value === null || value === undefined) return null;
  if (typeof value === "string") return scrubText(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();

  if (Array.isArray(value)) {
    const capped = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeValue(item, depth + 1));
    const extra = value.length - capped.length;
    if (extra > 0) capped.push(`[+${extra} more]`);
    return capped;
  }

  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (raw === undefined) continue;
      const lower = key.toLowerCase();
      if (
        lower === "csv_base64" ||
        lower === "csv" ||
        lower === "csv_text" ||
        lower === "csv_content"
      ) {
        out[key] = OMITTED;
        continue;
      }
      if (
        lower === "content" &&
        typeof raw === "string" &&
        raw.length > MAX_STRING_LENGTH
      ) {
        out[key] = `[OMITTED ${raw.length} chars]`;
        continue;
      }
      if (isSensitiveKey(key)) {
        out[key] = REDACTED;
        continue;
      }
      out[key] = sanitizeValue(raw, depth + 1);
    }
    return out;
  }

  // functions/symbols/etc. are not valid JSON — drop them.
  return null;
}

/** Returns a JSON-safe summary of arbitrary tool params, never secrets/CSV. */
export function sanitizeParams(input: unknown): Record<string, unknown> {
  if (input === null || input === undefined) return {};
  if (typeof input === "object" && !Array.isArray(input)) {
    const sanitized = sanitizeValue(input, 0);
    return (sanitized as Record<string, unknown>) ?? {};
  }
  return { value: sanitizeValue(input, 0) };
}

/** Scrubs + truncates a tool/domain error message for the `error` column. */
export function sanitizeErrorText(error: string | null | undefined): string | null {
  if (error === null || error === undefined) return null;
  const scrubbed = scrubText(error, MAX_ERROR_LENGTH);
  return scrubbed.length > 0 ? scrubbed : null;
}

/**
 * Sanitizes the `idempotency_key` for its dedicated `audit_log` column:
 * trims, scrubs bearer/mm_ tokens and truncates to 128 chars. Returns null
 * for absent/blank/non-string keys (e.g. read calls). Not a secret by itself.
 */
export function sanitizeIdempotencyKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return scrubText(trimmed, MAX_IDEMPOTENCY_KEY_LENGTH);
}

/**
 * Returns a small JSON-safe summary of a tool result (`result_summary` column).
 *
 * Reuses the params sanitizer (secrets redacted, `csv_base64` dropped, long
 * strings truncated, arrays capped). If the sanitized payload is still larger
 * than `MAX_RESULT_LENGTH`, only its shape is kept: each oversized field is
 * replaced by `[OMITTED n chars]` / `[OMITTED n items]`, so a long transaction
 * list or import report never lands raw in the audit row.
 */
export function summarizeResult(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  const sanitized = sanitizeValue(value, 0);
  if (sanitized === null || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return { value: sanitized };
  }
  const record = sanitized as Record<string, unknown>;
  const serialized = JSON.stringify(record);
  if (serialized.length <= MAX_RESULT_LENGTH) return record;

  const out: Record<string, unknown> = {
    _truncated: `[OMITTED ${serialized.length} chars]`,
  };
  for (const [key, item] of Object.entries(record)) {
    const entryJson = JSON.stringify(item) ?? "";
    if (entryJson.length <= MAX_RESULT_FIELD_LENGTH) {
      out[key] = item;
    } else if (Array.isArray(item)) {
      out[key] = `[OMITTED ${item.length} items]`;
    } else {
      out[key] = `[OMITTED ${entryJson.length} chars]`;
    }
  }
  return out;
}

export interface AuditEntryInput {
  ownerId: string;
  tokenId: string | null;
  tokenName?: string | null;
  scope?: string | null;
  tool: string;
  params: unknown;
  /** Tool result payload (raw); summarized by `summarizeResult`. */
  result?: unknown;
  ok: boolean;
  error?: string | null;
  /** True when the call carried `dry_run: true` (plan §6.2). */
  dryRun?: boolean;
  /** Raw `idempotency_key` from a write call; sanitized by the builder. */
  idempotencyKey?: string | null;
  durationMs: number;
}

export interface AuditRow {
  owner_id: string;
  token_id: string | null;
  token_name: string | null;
  scope: string | null;
  tool: string;
  params: Record<string, unknown>;
  result_summary: Record<string, unknown>;
  ok: boolean;
  error: string | null;
  dry_run: boolean;
  idempotency_key: string | null;
  duration_ms: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Builds the exact `audit_log` row (snake_case) from a dispatcher entry. */
export function buildAuditRow(entry: AuditEntryInput): AuditRow {
  const duration = Number.isFinite(entry.durationMs) ? Math.round(entry.durationMs) : 0;
  const tokenId = entry.tokenId && UUID_RE.test(entry.tokenId) ? entry.tokenId : null;
  return {
    owner_id: entry.ownerId,
    token_id: tokenId,
    token_name: entry.tokenName
      ? truncateString(entry.tokenName, MAX_STRING_LENGTH)
      : null,
    scope: entry.scope ?? null,
    tool: entry.tool,
    params: sanitizeParams(entry.params),
    result_summary: summarizeResult(entry.result),
    ok: entry.ok,
    error: sanitizeErrorText(entry.error),
    dry_run: entry.dryRun === true,
    idempotency_key: sanitizeIdempotencyKey(entry.idempotencyKey),
    duration_ms: Math.max(0, duration),
  };
}
