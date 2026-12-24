import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E do `/config` (TASK-6.4).
 *
 * Bloco autenticado com o login real (magic link via service_role trocado em
 * `/auth/callback`), leitura/escrita sob RLS do owner, contra o build de
 * produção e o Supabase real. Critério da task: a página lista contas,
 * categorias, tokens e as 25 tools do MCP (11 read + 14 write); o E2E cria um
 * token read pela UI (valor em claro aparece 1×; o banco guarda só o sha256),
 * chama `/api/mcp` `tools/list` com ele → 200 + as 11 tools read, revoga o
 * token pela UI e a chamada seguinte com o mesmo Bearer → 401.
 *
 * O token criado é apagado no `finally` (service_role) — nenhum outro estado
 * do banco é alterado.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/config.png");

const READ_TOOLS = [
  "get_balance",
  "list_accounts",
  "list_transactions",
  "export_transactions",
  "get_realized",
  "get_forecast",
  "list_bills",
  "get_budget",
  "list_budgets",
  "list_transfers",
  "list_import_batches",
];
const WRITE_TOOLS = [
  "create_transaction",
  "update_transaction",
  "delete_transaction",
  "link_refund",
  "create_transfer",
  "upsert_bill",
  "mark_bill_paid",
  "delete_bill",
  "delete_transfer",
  "upsert_budget",
  "import_extrato",
  "compute_payroll",
  "upsert_account",
  "delete_account",
];
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS];

function loadEnv(): { url: string; serviceKey: string; email: string } | null {
  const file = resolve(ROOT, ".env.local");
  if (!existsSync(file)) return null;
  const values = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1]) {
      values.set(match[1], (match[2] ?? "").trim().replace(/^["']|["']$/g, ""));
    }
  }
  const url = values.get("NEXT_PUBLIC_SUPABASE_URL");
  const serviceKey = values.get("SUPABASE_SERVICE_ROLE_KEY");
  const email = values.get("ALLOWED_EMAIL");
  if (!url || !serviceKey || !email) return null;
  return { url, serviceKey, email };
}

type Admin = SupabaseClient;

async function loginAsOwner(page: Page, baseURL: string, admin: Admin, email: string) {
  const nextParam = encodeURIComponent("/config");
  const { data, error } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
    options: { redirectTo: `${baseURL}/auth/callback?next=${nextParam}` },
  });
  expect(error, "admin.generateLink").toBeNull();
  const tokenHash = data?.properties?.hashed_token;
  expect(tokenHash, "hashed_token").toBeTruthy();
  if (!tokenHash) throw new Error("missing hashed_token");

  await page.goto(
    `/auth/callback?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=${nextParam}`,
  );
  await expect(page).toHaveURL(/\/config/);
}

function mcpHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
}

function parseMcpMessages(contentType: string, text: string): Record<string, unknown>[] {
  if (contentType.includes("text/event-stream")) {
    const messages: Record<string, unknown>[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload) messages.push(JSON.parse(payload) as Record<string, unknown>);
    }
    return messages;
  }
  return [JSON.parse(text) as Record<string, unknown>];
}

async function mcpPost(
  request: APIRequestContext,
  baseURL: string,
  token: string,
  body: Record<string, unknown>,
) {
  const response = await request.post(`${baseURL}/api/mcp`, {
    headers: mcpHeaders(token),
    data: body,
  });
  return {
    status: response.status(),
    contentType: response.headers()["content-type"] ?? "",
    text: await response.text(),
  };
}

async function mcpToolNames(
  request: APIRequestContext,
  baseURL: string,
  token: string,
): Promise<{ status: number; names: string[] }> {
  const result = await mcpPost(request, baseURL, token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  if (result.status !== 200) return { status: result.status, names: [] };
  const messages = parseMcpMessages(result.contentType, result.text);
  const names: string[] = [];
  for (const message of messages) {
    const payload = message.result as { tools?: { name?: string }[] } | undefined;
    for (const tool of payload?.tools ?? []) {
      if (typeof tool.name === "string") names.push(tool.name);
    }
  }
  return { status: result.status, names };
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

test.describe("Config `/config` (TASK-6.4)", () => {
  test("lista tools/docs, cria token, chama o MCP, revoga e a próxima chamada dá 401", async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env) return;

    const base = baseURL ?? "http://localhost:3000";
    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Contadores esperados direto do banco (accounts/categories do seed).
    const [accountsRes, categoriesRes] = await Promise.all([
      admin.from("accounts").select("id", { count: "exact" }),
      admin.from("categories").select("id", { count: "exact" }),
    ]);
    expect(accountsRes.error, "admin count accounts").toBeNull();
    expect(categoriesRes.error, "admin count categories").toBeNull();
    const accountCount = accountsRes.count ?? 0;
    const categoryCount = categoriesRes.count ?? 0;
    expect(accountCount).toBeGreaterThan(0);
    expect(categoryCount).toBeGreaterThan(0);

    const tokenName = `e2e-config-${Date.now()}`;
    let createdId: string | null = null;
    let createdToken: string | null = null;

    const cleanup = async () => {
      const ids = new Set<string>();
      if (createdId) ids.add(createdId);
      const { data } = await admin.from("mcp_tokens").select("id").eq("name", tokenName);
      for (const row of (data ?? []) as { id: string }[]) ids.add(row.id);
      if (ids.size > 0) {
        await admin
          .from("mcp_tokens")
          .delete()
          .in("id", [...ids]);
      }
    };

    try {
      await loginAsOwner(page, base, admin, env.email);

      await expect(
        page.getByRole("heading", { level: 1, name: "Configurações e MCP" }),
      ).toBeVisible({ timeout: 30_000 });

      // --- Contas e categorias: todas as linhas do banco aparecem na página.
      const accounts = page.locator("#contas ul > li");
      const categories = page.locator("#categorias ul > li");
      await expect(accounts).toHaveCount(accountCount);
      await expect(categories).toHaveCount(categoryCount);
      await expect(page.locator("#contas")).toContainText("Usável no saldo");
      await expect(page.locator("#categorias")).toContainText("Categorias");

      // --- Docs do MCP: as 25 tools (11 read + 14 write) listadas na página.
      const docs = page.locator("#docs");
      await expect(docs).toBeVisible();
      await expect(docs).toContainText("11 read · 14 write · 25 tools");
      await expect(docs).toContainText("https://mimoney.marcelinosandroni.com/api/mcp");
      const toolLists = docs.locator("ul");
      await expect(toolLists).toHaveCount(2);
      const readCards = toolLists.nth(0).locator(":scope > li");
      const writeCards = toolLists.nth(1).locator(":scope > li");
      await expect(readCards).toHaveCount(READ_TOOLS.length);
      await expect(writeCards).toHaveCount(WRITE_TOOLS.length);
      const readTexts = await readCards.allInnerTexts();
      for (const name of READ_TOOLS) {
        expect(
          readTexts.some((text) => text.includes(name)),
          `read tool ${name} documentada`,
        ).toBe(true);
      }
      const writeTexts = await writeCards.allInnerTexts();
      for (const name of WRITE_TOOLS) {
        expect(
          writeTexts.some((text) => text.includes(name)),
          `write tool ${name} documentada`,
        ).toBe(true);
      }
      for (const name of ALL_TOOLS) {
        await expect(docs).toContainText(name);
      }
      await expect(docs).toContainText("idempotency_key");

      // --- Cria um token read pela UI: valor em claro só aparece uma vez.
      await page.locator("#token-name").fill(tokenName);
      await page.locator("#token-scope").selectOption("read");
      await page.getByRole("button", { name: "Criar token" }).click();

      const createdBox = page.locator('[data-testid="created-token"]');
      await expect(createdBox).toBeVisible({ timeout: 30_000 });
      createdToken = (await createdBox.innerText()).trim();
      expect(createdToken).toMatch(/^mm_[A-Za-z0-9_-]{40,}$/);
      await expect(page.locator("#tokens")).toContainText(
        `token “${tokenName}” criado · read`,
      );

      if (existsSync(dirname(SCREENSHOT)) === false)
        mkdirSync(dirname(SCREENSHOT), { recursive: true });
      await page.screenshot({ path: SCREENSHOT, fullPage: true });

      // Banco guarda só o sha256; nunca o token em claro.
      const stored = await admin
        .from("mcp_tokens")
        .select("id, name, scope, token_hash, revoked_at")
        .eq("name", tokenName)
        .single();
      expect(stored.error, "admin token row").toBeNull();
      const row = stored.data as {
        id: string;
        name: string;
        scope: string;
        token_hash: string;
        revoked_at: string | null;
      };
      createdId = row.id;
      expect(row.scope).toBe("read");
      expect(row.revoked_at).toBeNull();
      expect(row.token_hash).toBe(sha256Hex(createdToken));
      expect(row.token_hash).not.toContain(createdToken);

      // Recarrega: o token em claro sumiu da página, mas a linha está na lista
      // como ativa; o token recém-criado vem da action state (só na 1ª render).
      await page.reload();
      await expect(
        page.getByRole("heading", { level: 1, name: "Configurações e MCP" }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-testid="created-token"]')).toHaveCount(0);

      const rows = page.locator("#tokens tbody tr");
      const createdRow = rows.filter({ hasText: tokenName });
      await expect(createdRow).toHaveCount(1);
      await expect(createdRow).toContainText("read");
      await expect(createdRow).toContainText("ativo");

      // --- Chamada real ao /api/mcp com o token novo: 200 e as 11 tools read.
      const listed = await mcpToolNames(request, base, createdToken);
      expect(listed.status, "tools/list com token ativo").toBe(200);
      expect([...listed.names].sort()).toEqual([...READ_TOOLS].sort());
      expect(listed.names).not.toContain("create_transaction");

      // Token read chamando tool write → 403 (escopo insuficiente).
      const forbidden = await mcpPost(request, base, createdToken, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "create_transaction",
          arguments: {
            idempotency_key: `e2e-config-${Date.now()}`,
            amount_cents: 100,
            description: "e2e config",
            direction: "out",
            occurred_on: "2026-12-18",
          },
        },
      });
      expect(forbidden.status, "read token em tool write").toBe(403);

      // --- Revoga pela UI em dois passos: o primeiro clique só pede
      // confirmação (nada é revogado), o segundo submete → flash de confirmação
      // e linha "revogado".
      await createdRow.getByRole("button", { name: "Revogar" }).click();
      await expect(createdRow).toContainText("ativo");
      const confirmRevoke = createdRow.getByRole("button", {
        name: `Confirmar revogação do token ${tokenName}`,
      });
      await expect(confirmRevoke).toBeVisible();
      await confirmRevoke.click();
      await expect(page).toHaveURL(/\/config\?ok=token-revogado/, {
        timeout: 30_000,
      });
      await expect(
        page.getByText("Token revogado. A próxima chamada com ele recebe 401."),
      ).toBeVisible();
      const revokedRow = page.locator("#tokens tbody tr").filter({ hasText: tokenName });
      await expect(revokedRow).toContainText("revogado");
      await expect(revokedRow.getByRole("button", { name: "Revogar" })).toHaveCount(0);

      const revoked = await admin
        .from("mcp_tokens")
        .select("revoked_at")
        .eq("id", createdId)
        .single();
      expect(revoked.error, "admin revoked token").toBeNull();
      expect((revoked.data as { revoked_at: string | null }).revoked_at).toBeTruthy();

      // --- A chamada seguinte com o mesmo Bearer → 401 unauthorized.
      const afterRevoke = await mcpPost(request, base, createdToken, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: {},
      });
      expect(afterRevoke.status, "tools/list com token revogado").toBe(401);
      expect(JSON.parse(afterRevoke.text)).toEqual({ error: "unauthorized" });

      // Sanidade: sem Bearer também é 401.
      const noAuth = await request.post(`${base}/api/mcp`, {
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        data: { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
      });
      expect(noAuth.status()).toBe(401);
    } finally {
      await cleanup();
    }
  });
});
