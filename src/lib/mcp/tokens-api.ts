/**
 * Authenticated JSON API for MCP token management (parity with the `/config`
 * screen and the `pnpm mcp:token` CLI):
 *
 *   GET    /api/mcp/tokens        → list token metadata for the signed-in owner
 *   POST   /api/mcp/tokens        → create a token; clear value returned ONCE
 *   DELETE /api/mcp/tokens/<id>   → revoke a token (idempotent, never deletes)
 *
 * Security contract:
 *   - Auth is the Supabase session cookie only; no session → 401.
 *   - Every store is bound to the session owner id (owner scoping) and RLS
 *     enforces `owner_id = auth.uid()` underneath.
 *   - Mutations require a same-origin `Origin` header when the browser sends
 *     one (CSRF) and are rate-limited per owner (10 / 5 min).
 *   - `list` never selects `token_hash` and never returns clear token text;
 *     the clear token appears only in the POST 201 body, with `no-store`.
 *   - Responses never log or echo the bearer token.
 *
 * Framework-free on purpose: route handlers inject `getOwner`/`createStore`
 * and the unit tests exercise these handlers directly.
 */

import {
  checkRateLimit,
  type RateLimitOptions,
  TOKEN_MUTATION_LIMIT,
} from "@/lib/server/rate-limit";
import type { TokenStore } from "./token-service";
import { createToken, listTokens, revokeToken } from "./token-service";

export interface TokensApiDeps {
  getOwner: () => Promise<{ id: string } | null>;
  createStore: (ownerId: string) => TokenStore;
  now?: () => number;
  rateLimit?: RateLimitOptions;
}

const NO_STORE = "no-store";

function json(
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": NO_STORE,
      ...headers,
    },
  });
}

/**
 * CSRF gate for mutations: a browser always sends `Origin` on cross-site
 * POST/DELETE, so reject when it is present and does not match the request
 * host. Non-browser callers without `Origin` still need a valid session cookie.
 */
export function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  const hostHeader =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!hostHeader) return false;
  const host = (hostHeader.split(",")[0] ?? "").trim().toLowerCase();
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function rateLimitKey(ownerId: string): string {
  return `mcp-token:${ownerId}`;
}

function tooMany(retryAfterSeconds: number): Response {
  return json({ error: "rate_limited", retryAfterSeconds }, 429, {
    "retry-after": String(retryAfterSeconds),
  });
}

export async function handleListTokens(deps: TokensApiDeps): Promise<Response> {
  const owner = await deps.getOwner();
  if (!owner) return json({ error: "unauthorized" }, 401);

  const result = await listTokens(deps.createStore(owner.id));
  if (!result.ok) return json({ error: "db_error" }, 500);
  // `rows` is metadata only (id, name, scope, dates, revokedAt) — never a hash.
  return json({ tokens: result.rows }, 200);
}

function fieldString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

export async function handleCreateToken(
  request: Request,
  deps: TokensApiDeps,
): Promise<Response> {
  const owner = await deps.getOwner();
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (!isAllowedOrigin(request)) return json({ error: "forbidden_origin" }, 403);

  const limit = checkRateLimit(
    rateLimitKey(owner.id),
    deps.rateLimit ?? TOKEN_MUTATION_LIMIT,
    deps.now?.() ?? Date.now(),
  );
  if (!limit.allowed) return tooMany(limit.retryAfterSeconds);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const record =
    payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  const name = fieldString(record, "name");
  const scope = fieldString(record, "scope");
  // The UI/API only mint read|write; `admin` stays reserved for the CLI.
  if (scope !== "read" && scope !== "write") {
    return json({ error: "invalid_scope" }, 400);
  }

  const result = await createToken(deps.createStore(owner.id), { name, scope }, owner.id);
  if (!result.ok) {
    switch (result.error) {
      case "invalid_name":
      case "invalid_scope":
        return json({ error: result.error }, 400);
      case "name_taken":
        return json({ error: "name_taken" }, 409);
      default:
        return json({ error: "db_error" }, 500);
    }
  }

  // The ONLY response that carries the clear token.
  return json({ token: result.token, tokenShownOnce: true, row: result.row }, 201, {
    "cache-control": "no-store, private",
  });
}

export async function handleRevokeToken(
  request: Request,
  id: string,
  deps: TokensApiDeps,
): Promise<Response> {
  const owner = await deps.getOwner();
  if (!owner) return json({ error: "unauthorized" }, 401);
  if (!isAllowedOrigin(request)) return json({ error: "forbidden_origin" }, 403);

  const limit = checkRateLimit(
    rateLimitKey(owner.id),
    deps.rateLimit ?? TOKEN_MUTATION_LIMIT,
    deps.now?.() ?? Date.now(),
  );
  if (!limit.allowed) return tooMany(limit.retryAfterSeconds);

  const result = await revokeToken(deps.createStore(owner.id), id);
  if (!result.ok) {
    switch (result.error) {
      case "invalid_id":
        return json({ error: "invalid_id" }, 400);
      case "not_found":
        return json({ error: "not_found" }, 404);
      default:
        return json({ error: "db_error" }, 500);
    }
  }

  return json({ status: result.status, row: result.row }, 200);
}
