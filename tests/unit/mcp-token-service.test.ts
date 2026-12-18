import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type CreateTokenRecord,
  createToken,
  generateMcpToken,
  listTokens,
  type McpTokenRow,
  revokeToken,
  sha256Hex,
  type TokenStore,
  TokenStoreError,
} from "@/lib/mcp/token-service";

interface StoredToken extends McpTokenRow {
  ownerId: string;
  tokenHash: string;
}

function createMemoryStore(): {
  store: TokenStore;
  rows: StoredToken[];
  inserts: CreateTokenRecord[];
} {
  const rows: StoredToken[] = [];
  const inserts: CreateTokenRecord[] = [];
  let sequence = 0;

  const store: TokenStore = {
    async insert(input) {
      inserts.push(input);
      if (rows.some((row) => row.revokedAt === null && row.name === input.name)) {
        throw new TokenStoreError("name_taken");
      }
      sequence += 1;
      const row: StoredToken = {
        id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
        ownerId: input.ownerId,
        name: input.name,
        scope: input.scope,
        tokenHash: input.tokenHash,
        createdAt: `2026-12-18T12:00:0${sequence}.000Z`,
        lastUsedAt: null,
        revokedAt: null,
      };
      rows.push(row);
      const { ownerId: _ownerId, tokenHash: _tokenHash, ...meta } = row;
      return meta;
    },

    async list() {
      return [...rows]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ ownerId: _ownerId, tokenHash: _tokenHash, ...meta }) => meta);
    },

    async revoke(id, revokedAt) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return { status: "not_found" };
      if (row.revokedAt !== null) {
        const { ownerId: _ownerId, tokenHash: _tokenHash, ...meta } = row;
        return { status: "already_revoked", row: meta };
      }
      row.revokedAt = revokedAt;
      const { ownerId: _ownerId, tokenHash: _tokenHash, ...meta } = row;
      return { status: "revoked", row: meta };
    },
  };

  return { store, rows, inserts };
}

const OWNER_ID = "11111111-1111-4111-8111-111111111111";

describe("generateMcpToken", () => {
  it("generates an mm_ token with >=32 bytes of entropy and its sha256 hex", () => {
    const { token, tokenHash } = generateMcpToken();
    expect(token.startsWith("mm_")).toBe(true);
    expect(token).toMatch(/^mm_[A-Za-z0-9_-]{43}$/);
    // 43 base64url chars = 32 bytes (no padding).
    expect(Buffer.from(token.slice(3), "base64url")).toHaveLength(32);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(createHash("sha256").update(token, "utf8").digest("hex"));
    expect(sha256Hex(token)).toBe(tokenHash);
    expect(tokenHash).not.toContain(token);
  });

  it("never repeats a token across calls", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => generateMcpToken().token));
    expect(tokens.size).toBe(50);
  });
});

describe("createToken", () => {
  it("returns the clear token once and stores only its sha256 hash", async () => {
    const { store, rows, inserts } = createMemoryStore();
    const result = await createToken(
      store,
      { name: "  Claude Desktop  ", scope: "read" },
      OWNER_ID,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.token).toMatch(/^mm_[A-Za-z0-9_-]{43}$/);
    expect(result.row.name).toBe("Claude Desktop");
    expect(result.row.scope).toBe("read");
    expect(result.row.revokedAt).toBeNull();
    expect("tokenHash" in result.row).toBe(false);

    // Persisted record carries only the digest — never the clear text.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(sha256Hex(result.token));
    expect(JSON.stringify(rows)).not.toContain(result.token);
    expect(JSON.stringify(inserts)).not.toContain(result.token);
    expect(inserts[0]?.ownerId).toBe(OWNER_ID);
  });

  it("rejects empty, whitespace-only and overlong names without touching the store", async () => {
    const { store, inserts } = createMemoryStore();
    for (const name of ["", "   ", "x".repeat(61)]) {
      const result = await createToken(store, { name, scope: "read" }, OWNER_ID);
      expect(result).toEqual({ ok: false, error: "invalid_name" });
    }
    expect(inserts).toHaveLength(0);
  });

  it("rejects an unknown scope", async () => {
    const { store, inserts } = createMemoryStore();
    const result = await createToken(
      store,
      { name: "x", scope: "root" as unknown as "read" },
      OWNER_ID,
    );
    expect(result).toEqual({ ok: false, error: "invalid_scope" });
    expect(inserts).toHaveLength(0);
  });

  it("maps a duplicate active name to name_taken", async () => {
    const { store } = createMemoryStore();
    const first = await createToken(store, { name: "Hermes", scope: "read" }, OWNER_ID);
    expect(first.ok).toBe(true);

    const second = await createToken(store, { name: "Hermes", scope: "write" }, OWNER_ID);
    expect(second).toEqual({ ok: false, error: "name_taken" });
  });
});

describe("listTokens", () => {
  it("lists metadata only, newest first, never the hash", async () => {
    const { store } = createMemoryStore();
    await createToken(store, { name: "primeiro", scope: "read" }, OWNER_ID);
    await createToken(store, { name: "segundo", scope: "write" }, OWNER_ID);

    const result = await listTokens(store);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows.map((row) => row.name)).toEqual(["segundo", "primeiro"]);
    for (const row of result.rows) {
      expect(Object.keys(row).sort()).toEqual([
        "createdAt",
        "id",
        "lastUsedAt",
        "name",
        "revokedAt",
        "scope",
      ]);
      expect(JSON.stringify(row)).not.toMatch(/[0-9a-f]{64}/);
    }
  });
});

describe("revokeToken", () => {
  it("sets revoked_at and keeps the row (idempotent, never deletes)", async () => {
    const { store, rows } = createMemoryStore();
    const created = await createToken(
      store,
      { name: "revogavel", scope: "read" },
      OWNER_ID,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const now = new Date("2026-12-18T15:30:00.000Z");
    const revoked = await revokeToken(store, created.row.id, now);
    expect(revoked.ok).toBe(true);
    if (!revoked.ok) return;
    expect(revoked.status).toBe("revoked");
    expect(revoked.row.revokedAt).toBe("2026-12-18T15:30:00.000Z");
    expect(rows).toHaveLength(1);

    const again = await revokeToken(
      store,
      created.row.id,
      new Date("2026-12-18T16:00:00.000Z"),
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.status).toBe("already_revoked");
    // Original revocation timestamp is preserved.
    expect(again.row.revokedAt).toBe("2026-12-18T15:30:00.000Z");
  });

  it("answers not_found for an unknown uuid and invalid_id for junk", async () => {
    const { store } = createMemoryStore();
    const missing = await revokeToken(store, "99999999-9999-4999-8999-999999999999");
    expect(missing).toEqual({ ok: false, error: "not_found" });

    const junk = await revokeToken(store, "not-a-uuid");
    expect(junk).toEqual({ ok: false, error: "invalid_id" });
  });
});
