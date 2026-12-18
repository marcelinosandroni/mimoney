import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const URL = process.env.LOCAL_API_URL ?? "";
const ANON = process.env.LOCAL_ANON_KEY ?? "";
const SERVICE = process.env.LOCAL_SERVICE_ROLE_KEY ?? "";
const LOCAL_ENV_READY = Boolean(URL && ANON && SERVICE);

// Dummy fallback keeps module load safe when the suite is skipped (no LOCAL_*).
const adminClient = createClient(URL || "http://127.0.0.1:54321", SERVICE || "dummy", {
  auth: { persistSession: false, autoRefreshToken: false },
});

vi.mock("@/lib/server/supabase/admin", () => ({ supabaseAdmin: adminClient }));

const suffix = Date.now().toString(36);
const email = `config-local-${suffix}@example.com`;
const password = `s3nha-forte-${suffix}`;

let userId = "";
let userToken = "";

// Opt-in against the LOCAL Supabase stack (never production). Run with:
//   eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' \
//     | sed -e 's/^API_URL=/export LOCAL_API_URL=/' \
//           -e 's/^ANON_KEY=/export LOCAL_ANON_KEY=/' \
//           -e 's/^SERVICE_ROLE_KEY=/export LOCAL_SERVICE_ROLE_KEY=/')"
//   pnpm vitest run tests/integration/local-config.test.ts
// Creates a throwaway user + allowlist row and cleans everything up in afterAll.
describe.skipIf(!LOCAL_ENV_READY)("local DB: /config flows (token-service + RLS)", () => {
  beforeAll(async () => {
    // Local DB only: allowlist the throwaway test email so RLS is_owner() passes.
    const allowed = await adminClient
      .from("allowed_emails")
      .insert({ email, label: `tmp-config-${suffix}` });
    if (allowed.error) throw new Error(`allowlist: ${allowed.error.message}`);

    const created = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (created.error || !created.data.user) {
      throw new Error(`createUser: ${created.error?.message}`);
    }
    userId = created.data.user.id;

    const anon = createClient(URL, ANON, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signed = await anon.auth.signInWithPassword({ email, password });
    if (signed.error || !signed.data.session) {
      throw new Error(`signIn: ${signed.error?.message}`);
    }
    userToken = signed.data.session.access_token;
  });

  afterAll(async () => {
    // Cleanup: tokens/accounts/categories cascade with the user, tokens first.
    await adminClient.from("mcp_tokens").delete().eq("owner_id", userId);
    await adminClient.from("accounts").delete().eq("owner_id", userId);
    await adminClient.from("categories").delete().eq("owner_id", userId);
    if (userId) await adminClient.auth.admin.deleteUser(userId);
    await adminClient.from("allowed_emails").delete().eq("email", email);
  });

  it("creates, lists, authenticates and revokes a token end to end", async () => {
    const { createSupabaseTokenStore, createToken, listTokens, revokeToken, sha256Hex } =
      await import("@/lib/mcp/token-service");
    const { authenticateBearer } = await import("@/lib/mcp/auth");

    const authed = createClient(URL, ANON, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${userToken}` } },
    });
    const store = createSupabaseTokenStore(authed, userId);

    const name = `local-tmp-${suffix}`;
    const created = await createToken(store, { name, scope: "read" }, userId);
    if (!created.ok) throw new Error(`createToken: ${created.error}`);
    expect(created.token).toMatch(/^mm_[A-Za-z0-9_-]{43}$/);

    // Raw DB row: sha256 hex only, no plaintext anywhere.
    const raw = await adminClient
      .from("mcp_tokens")
      .select("*")
      .eq("id", created.row.id)
      .single();
    expect(raw.error).toBeNull();
    expect(raw.data.token_hash).toBe(sha256Hex(created.token));
    expect(JSON.stringify(raw.data)).not.toContain(created.token);
    expect(Object.keys(raw.data)).toContain("token_hash");

    // Service list never emits token_hash.
    const listed = await listTokens(store);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      const row = listed.rows.find((r) => r.id === created.row.id);
      expect(row?.name).toBe(name);
      expect(JSON.stringify(listed.rows)).not.toContain(sha256Hex(created.token));
    }

    // authenticateBearer accepts the token before revoke (as /api/mcp would).
    const req = () =>
      new Request("http://127.0.0.1/api/mcp", {
        headers: { authorization: `Bearer ${created.token}` },
      });
    const before = await authenticateBearer(req());
    expect(before.ok).toBe(true);
    if (before.ok) {
      expect(before.token.ownerId).toBe(userId);
      expect(before.token.scope).toBe("read");
    }

    // Revoke → next call is 401-equivalent (authorize returns unauthorized).
    const revoked = await revokeToken(store, created.row.id);
    expect(revoked.ok).toBe(true);
    if (revoked.ok) expect(revoked.status).toBe("revoked");

    const after = await authenticateBearer(req());
    expect(after).toEqual({ ok: false, reason: "unauthorized" });

    // Idempotent second revoke.
    const again = await revokeToken(store, created.row.id);
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.status).toBe("already_revoked");
  });

  it("updates only name/usable/outside_balance on an account under RLS", async () => {
    // Authenticated client mirroring the Server Action's update under RLS.
    const authed = createClient(URL, ANON, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${userToken}` } },
    });

    const inserted = await authed
      .from("accounts")
      .insert({
        owner_id: userId,
        name: `tmp-conta-${suffix}`,
        kind: "bank",
        institution: "Banco Teste",
        card_mask: "1234",
        usable: true,
        outside_balance: false,
        opening_cents: 4321,
        note: "nota preservada",
      })
      .select("id")
      .single();
    expect(inserted.error).toBeNull();
    const id = inserted.data?.id as string;

    const updated = await authed
      .from("accounts")
      .update({
        name: `tmp-conta-renomeada-${suffix}`,
        usable: false,
        outside_balance: true,
      })
      .eq("id", id)
      .eq("owner_id", userId)
      .select(
        "id, name, usable, outside_balance, institution, card_mask, opening_cents, note",
      );
    expect(updated.error).toBeNull();
    expect(updated.data).toHaveLength(1);
    expect(updated.data?.[0]).toMatchObject({
      name: `tmp-conta-renomeada-${suffix}`,
      usable: false,
      outside_balance: true,
      institution: "Banco Teste",
      card_mask: "1234",
      opening_cents: 4321,
      note: "nota preservada",
    });
  });

  it("toggles category is_active under RLS", async () => {
    const authed = createClient(URL, ANON, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${userToken}` } },
    });

    const inserted = await authed
      .from("categories")
      .insert({
        owner_id: userId,
        name: `tmp-cat-${suffix}`,
        direction: "out",
      })
      .select("id")
      .single();
    expect(inserted.error).toBeNull();
    const id = inserted.data?.id as string;

    const updated = await authed
      .from("categories")
      .update({ is_active: false })
      .eq("id", id)
      .eq("owner_id", userId)
      .select("id, is_active");
    expect(updated.error).toBeNull();
    expect(updated.data).toEqual([{ id, is_active: false }]);
  });
});
