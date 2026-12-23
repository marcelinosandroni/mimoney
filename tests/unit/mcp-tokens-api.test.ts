import { beforeEach, describe, expect, it } from "vitest";
import { clampAuditLimit, mapAuditRow, RECENT_AUDIT_LIMIT } from "@/lib/mcp/audit-read";
import {
  isTokenHash,
  type McpTokenRow,
  type TokenStore,
  TokenStoreError,
} from "@/lib/mcp/token-service";
import {
  handleCreateToken,
  handleListTokens,
  handleRevokeToken,
  isAllowedOrigin,
  type TokensApiDeps,
} from "@/lib/mcp/tokens-api";
import {
  checkRateLimit,
  resetRateLimits,
  TOKEN_MUTATION_LIMIT,
} from "@/lib/server/rate-limit";

interface StoredToken extends McpTokenRow {
  ownerId: string;
  tokenHash: string;
}

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const REQUEST_HOST = "mimoney.dev.marcelinosandroni.com";

function metadata(row: StoredToken): McpTokenRow {
  // Mirrors the Supabase adapter: metadata only, decryptable fields never leave.
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
  };
}

function inMemoryStore(rows: StoredToken[], ownerId: string): TokenStore {
  return {
    async insert(input) {
      const active = rows.some(
        (row) =>
          row.ownerId === input.ownerId &&
          row.name === input.name &&
          row.revokedAt === null,
      );
      if (active) throw new TokenStoreError("name_taken", "duplicate name");
      const row: StoredToken = {
        id: crypto.randomUUID(),
        ownerId: input.ownerId,
        name: input.name,
        scope: input.scope,
        tokenHash: input.tokenHash,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        revokedAt: null,
      };
      rows.push(row);
      return metadata(row);
    },
    async list() {
      return rows
        .filter((row) => row.ownerId === ownerId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(metadata);
    },
    async revoke(id, revokedAt) {
      const row = rows.find((r) => r.id === id && r.ownerId === ownerId);
      if (!row) return { status: "not_found" };
      if (row.revokedAt !== null)
        return { status: "already_revoked", row: metadata(row) };
      row.revokedAt = revokedAt;
      return { status: "revoked", row: metadata(row) };
    },
  };
}

function setup(options: { ownerId?: string | null; now?: () => number } = {}) {
  const rows: StoredToken[] = [];
  let currentOwner: string | null =
    options.ownerId === undefined ? OWNER_A : options.ownerId;
  const deps: TokensApiDeps = {
    getOwner: async () => (currentOwner ? { id: currentOwner } : null),
    createStore: (ownerId) => inMemoryStore(rows, ownerId),
    now: options.now,
  };
  return {
    rows,
    deps,
    signIn: (id: string | null) => {
      currentOwner = id;
    },
  };
}

function postRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://${REQUEST_HOST}/api/mcp/tokens`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-host": REQUEST_HOST,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function revokeRequest(headers: Record<string, string> = {}): Request {
  return new Request(`https://${REQUEST_HOST}/api/mcp/tokens/x`, {
    method: "DELETE",
    headers: { "x-forwarded-host": REQUEST_HOST, ...headers },
  });
}

beforeEach(() => {
  resetRateLimits();
});

describe("/api/mcp/tokens — authentication", () => {
  it("401 on list, create and revoke without a session", async () => {
    const { deps } = setup({ ownerId: null });

    const list = await handleListTokens(deps);
    expect(list.status).toBe(401);
    expect(await list.json()).toEqual({ error: "unauthorized" });

    const create = await handleCreateToken(
      postRequest({ name: "Hermes", scope: "read" }),
      deps,
    );
    expect(create.status).toBe(401);

    const revoke = await handleRevokeToken(
      revokeRequest(),
      "33333333-3333-4333-8333-333333333333",
      deps,
    );
    expect(revoke.status).toBe(401);
  });
});

describe("/api/mcp/tokens — create / list / revoke", () => {
  it("returns the clear token ONCE on create and stores only its sha256 hash", async () => {
    const { deps, rows } = setup();

    const response = await handleCreateToken(
      postRequest({ name: "  Hermes dev  ", scope: "read" }),
      deps,
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");

    const body = (await response.json()) as {
      token: string;
      tokenShownOnce: boolean;
      row: McpTokenRow;
    };
    expect(body.token).toMatch(/^mm_[A-Za-z0-9_-]{43}$/);
    expect(body.tokenShownOnce).toBe(true);
    expect(body.row.name).toBe("Hermes dev");
    expect(body.row.scope).toBe("read");
    expect(body.row).not.toHaveProperty("tokenHash");

    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("token");
    expect(isTokenHash(rows[0]?.tokenHash ?? "")).toBe(true);
    expect(rows[0]?.tokenHash).not.toBe(body.token);
  });

  it("list returns metadata only — never the clear token and never the hash", async () => {
    const { deps, rows } = setup();
    const created = await handleCreateToken(
      postRequest({ name: "Hermes", scope: "write" }),
      deps,
    );
    const createdBody = (await created.json()) as { token: string };

    const list = await handleListTokens(deps);
    expect(list.status).toBe(200);
    const text = await list.text();
    const parsed = JSON.parse(text) as { tokens: McpTokenRow[] };

    expect(parsed.tokens).toHaveLength(1);
    expect(Object.keys(parsed.tokens[0] ?? {}).sort()).toEqual([
      "createdAt",
      "id",
      "lastUsedAt",
      "name",
      "revokedAt",
      "scope",
    ]);
    expect(text).not.toContain(createdBody.token);
    expect(text).not.toContain(rows[0]?.tokenHash ?? "never-matches");
    expect(text).not.toMatch(/[0-9a-f]{64}/);
  });

  it("scopes list/revoke to the session owner (other owner's token is invisible)", async () => {
    const { deps, rows, signIn } = setup();

    const created = await handleCreateToken(
      postRequest({ name: "Do A", scope: "read" }),
      deps,
    );
    const tokenA = ((await created.json()) as { row: McpTokenRow }).row;

    signIn(OWNER_B);
    const listB = await handleListTokens(deps);
    expect(((await listB.json()) as { tokens: McpTokenRow[] }).tokens).toEqual([]);

    const revokeB = await handleRevokeToken(revokeRequest(), tokenA.id, deps);
    expect(revokeB.status).toBe(404);
    expect(rows[0]?.revokedAt).toBeNull();

    // Creating with the same name under another owner is allowed (per-owner unique).
    const createdB = await handleCreateToken(
      postRequest({ name: "Do A", scope: "write" }),
      deps,
    );
    expect(createdB.status).toBe(201);
    expect(rows).toHaveLength(2);
  });

  it("revokes by id (idempotent) and never deletes the row", async () => {
    const { deps, rows } = setup();
    const created = await handleCreateToken(
      postRequest({ name: "Hermes", scope: "read" }),
      deps,
    );
    const id = ((await created.json()) as { row: McpTokenRow }).row.id;

    const first = await handleRevokeToken(revokeRequest(), id, deps);
    expect(first.status).toBe(200);
    expect((await first.json()) as unknown).toMatchObject({ status: "revoked" });

    const second = await handleRevokeToken(revokeRequest(), id, deps);
    expect(second.status).toBe(200);
    expect((await second.json()) as unknown).toMatchObject({ status: "already_revoked" });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).not.toBeNull();

    // Reusing the name after a revoke is allowed (unique only among active rows).
    const again = await handleCreateToken(
      postRequest({ name: "Hermes", scope: "read" }),
      deps,
    );
    expect(again.status).toBe(201);
  });

  it("rejects invalid name/scope/id and duplicate active names with 4xx", async () => {
    const { deps } = setup();

    expect(
      (await handleCreateToken(postRequest({ name: "   ", scope: "read" }), deps)).status,
    ).toBe(400);
    expect(
      (await handleCreateToken(postRequest({ name: "Hermes", scope: "admin" }), deps))
        .status,
    ).toBe(400);
    expect(
      (await handleCreateToken(postRequest({ name: "Hermes", scope: "junk" }), deps))
        .status,
    ).toBe(400);

    expect(
      (await handleCreateToken(postRequest({ name: "Hermes", scope: "read" }), deps))
        .status,
    ).toBe(201);
    const dup = await handleCreateToken(
      postRequest({ name: "Hermes", scope: "write" }),
      deps,
    );
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: "name_taken" });

    const invalidId = await handleRevokeToken(revokeRequest(), "not-a-uuid", deps);
    expect(invalidId.status).toBe(400);
    expect(await invalidId.json()).toEqual({ error: "invalid_id" });

    const malformed = new Request(`https://${REQUEST_HOST}/api/mcp/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-host": REQUEST_HOST },
      body: "{not json",
    });
    expect((await handleCreateToken(malformed, deps)).status).toBe(400);
  });
});

describe("/api/mcp/tokens — CSRF origin and rate limit", () => {
  it("isAllowedOrigin accepts missing or same-origin Origin and rejects cross-site", () => {
    const same = postRequest({}, { origin: `https://${REQUEST_HOST}` });
    expect(isAllowedOrigin(same)).toBe(true);

    const none = postRequest({});
    expect(isAllowedOrigin(none)).toBe(true);

    const evil = postRequest({}, { origin: "https://evil.example" });
    expect(isAllowedOrigin(evil)).toBe(false);

    const garbage = postRequest({}, { origin: "not a url" });
    expect(isAllowedOrigin(garbage)).toBe(false);
  });

  it("403 forbidden_origin on cross-site POST/DELETE", async () => {
    const { deps, rows } = setup();
    const evil = { origin: "https://evil.example" };

    const create = await handleCreateToken(
      postRequest({ name: "Hermes", scope: "read" }, evil),
      deps,
    );
    expect(create.status).toBe(403);
    expect(await create.json()).toEqual({ error: "forbidden_origin" });

    const revoke = await handleRevokeToken(
      revokeRequest(evil),
      crypto.randomUUID(),
      deps,
    );
    expect(revoke.status).toBe(403);

    expect(rows).toHaveLength(0);
  });

  it("429 rate_limited after the per-owner mutation budget is spent", async () => {
    let now = 1_000_000;
    const { deps } = setup({ now: () => now });
    const small = { limit: 2, windowMs: 60_000 };
    const limitedDeps: TokensApiDeps = { ...deps, rateLimit: small };

    expect(
      (await handleCreateToken(postRequest({ name: "Um", scope: "read" }), limitedDeps))
        .status,
    ).toBe(201);
    expect(
      (await handleCreateToken(postRequest({ name: "Dois", scope: "read" }), limitedDeps))
        .status,
    ).toBe(201);

    const blocked = await handleCreateToken(
      postRequest({ name: "Tres", scope: "read" }),
      limitedDeps,
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    expect((await blocked.json()) as unknown).toMatchObject({ error: "rate_limited" });

    now += 60_001;
    expect(
      (await handleCreateToken(postRequest({ name: "Tres", scope: "read" }), limitedDeps))
        .status,
    ).toBe(201);
  });

  it("checkRateLimit enforces the default budget and reports retryAfter", () => {
    const t0 = 5_000;
    for (let i = 0; i < TOKEN_MUTATION_LIMIT.limit; i += 1) {
      expect(checkRateLimit("k", TOKEN_MUTATION_LIMIT, t0).allowed).toBe(true);
    }
    const denied = checkRateLimit("k", TOKEN_MUTATION_LIMIT, t0);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBeGreaterThan(0);
    expect(checkRateLimit("other-key", TOKEN_MUTATION_LIMIT, t0).allowed).toBe(true);
  });
});

describe("audit-read metadata mapping", () => {
  it("maps audit_log rows without params/result columns", () => {
    const row = mapAuditRow({
      id: "42",
      ts: "2026-12-22T19:00:00.000Z",
      token_id: "11111111-1111-4111-8111-111111111111",
      token_name: "Hermes",
      scope: "write",
      tool: "complete_task",
      ok: false,
      error: "task not found",
      duration_ms: "12.6",
    });
    expect(row).toEqual({
      id: 42,
      ts: "2026-12-22T19:00:00.000Z",
      tokenId: "11111111-1111-4111-8111-111111111111",
      tokenName: "Hermes",
      scope: "write",
      tool: "complete_task",
      ok: false,
      error: "task not found",
      durationMs: 13,
    });
    expect(row).not.toHaveProperty("params");
    expect(row).not.toHaveProperty("resultSummary");
  });

  it("clamps the audit limit between 1 and 50 (default 20)", () => {
    expect(clampAuditLimit(undefined)).toBe(RECENT_AUDIT_LIMIT);
    expect(clampAuditLimit(0)).toBe(1);
    expect(clampAuditLimit(500)).toBe(50);
    expect(clampAuditLimit(Number.NaN)).toBe(RECENT_AUDIT_LIMIT);
  });
});
