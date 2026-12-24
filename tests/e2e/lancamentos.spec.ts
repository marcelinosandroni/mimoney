import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E do `/lancamentos` (TASK-2.5).
 *
 * O bloco autenticado usa o mesmo login real do dashboard: gera um magic link
 * com o service_role e troca o `token_hash` em `/auth/callback`, então toda
 * leitura/escrita roda sob RLS com a sessão do owner. O teste cria, filtra
 * (período, conta, categoria, direção), edita e exclui um lançamento e confere
 * que os KPIs de `/` refletem cada passo, restaurando os números ao início. A
 * limpeza via service_role garante que uma falha no meio não deixe resíduo no
 * ledger.
 *
 * O Supabase é o mesmo para todo ref em CI: outro run pode girar o magic link
 * do owner (`link-invalido`) ou deixar uma linha `E2E 2.5 ...` no mesmo dia.
 * Por isso o login tenta de novo com um link novo, as contagens de filtro
 * batem com o banco e os KPIs são conferidos como delta sobre a linha de base.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/lancamentos.png");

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

/**
 * O Supabase é compartilhado por todo ref em CI: um `generateLink` de outro run
 * rotaciona o token único e o callback cai em `/login?erro=link-invalido`. Pedir
 * um link novo e repetir é mais honesto do que falhar pela corrida do vizinho.
 */
async function loginAsOwner(page: Page, baseURL: string, admin: Admin, email: string) {
  const attempts = 4;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const { data, error } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo: `${baseURL}/auth/callback?next=%2Flancamentos` },
    });
    expect(error, "admin.generateLink").toBeNull();
    const tokenHash = data?.properties?.hashed_token;
    expect(tokenHash, "hashed_token").toBeTruthy();
    if (!tokenHash) throw new Error("missing hashed_token");

    await page.goto(
      `/auth/callback?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=%2Flancamentos`,
    );
    const landed = await page
      .waitForURL(/\/lancamentos/, { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (landed) return;
    if (!page.url().includes("erro=link-invalido")) break;
  }
  await expect(page).toHaveURL(/\/lancamentos/);
}

async function expectKpi(page: Page, label: string, value: string) {
  const card = page.locator(".card-metric").filter({ hasText: label });
  await expect(card, `KPI ${label}`).toHaveCount(1);
  await expect(card, `KPI ${label}`).toContainText(value);
}

/** "R$ 1.892,56" → 189256. The value is the second <p> of the KPI card. */
function brlToCents(text: string): number {
  const match = /R\$\s?([\d.]+),(\d{2})/.exec(text);
  if (!match?.[1] || !match[2]) throw new Error(`not a BRL amount: ${text}`);
  return Number(match[1].replace(/\./g, "")) * 100 + Number(match[2]);
}

function centsToBrl(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const reais = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const cent = String(abs % 100).padStart(2, "0");
  return `${sign}R$ ${reais},${cent}`;
}

async function kpiCents(page: Page, label: string): Promise<number> {
  const card = page.locator(".card-metric").filter({ hasText: label });
  await expect(card, `KPI ${label}`).toHaveCount(1);
  return brlToCents((await card.locator("p").nth(1).textContent()) ?? "");
}

async function totalLabel(page: Page): Promise<string> {
  const text = await page.locator('p.label-mono[aria-live="polite"]').textContent();
  return (text ?? "").trim();
}

function expectedTotal(count: number): string {
  return `${count} ${count === 1 ? "lançamento" : "lançamentos"}`;
}

async function countAdmin(
  admin: Admin,
  filters: {
    from?: string;
    to?: string;
    accountId?: string;
    categoryId?: string;
    direction?: "in" | "out";
  },
): Promise<number> {
  let query = admin.from("transactions").select("*", { count: "exact", head: true });
  if (filters.from) query = query.gte("occurred_on", filters.from);
  if (filters.to) query = query.lte("occurred_on", filters.to);
  if (filters.accountId) query = query.eq("account_id", filters.accountId);
  if (filters.categoryId) query = query.eq("category_id", filters.categoryId);
  if (filters.direction) query = query.eq("direction", filters.direction);
  const { count, error } = await query;
  expect(error, "admin count").toBeNull();
  return count ?? 0;
}

test.describe("Lançamentos (TASK-2.5)", () => {
  test("sem sessão, /lancamentos redireciona para /login com next", async ({ page }) => {
    await page.goto("/lancamentos");

    await expect(page).toHaveURL(/\/login\?next=%2Flancamentos$/);
    await expect(page.getByRole("heading", { name: "Entrar no MiMoney" })).toBeVisible();
  });

  test("owner cria, filtra, edita e exclui e o KPI reflete", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env || !baseURL) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const marker = `E2E 2.5 ${Date.now()}`;
    const edited = `${marker} editado`;
    const cleanup = async () => {
      const { error } = await admin
        .from("transactions")
        .delete()
        .or(`description.eq.${marker},description.eq.${edited}`);
      expect(error, "cleanup").toBeNull();
    };
    await cleanup();

    // Fixture ids needed by the form and the filter assertions.
    const { data: account, error: accountError } = await admin
      .from("accounts")
      .select("id")
      .eq("name", "C6")
      .single();
    expect(accountError, "account C6").toBeNull();
    const { data: categories, error: categoriesError } = await admin
      .from("categories")
      .select("id, name, direction")
      .eq("name", "comida");
    expect(categoriesError, "category comida").toBeNull();
    const category = categories?.find((row) => row.direction === "out");
    expect(category, "category comida out").toBeTruthy();
    if (!account || !category) return;

    const day = "2026-12-18";

    try {
      await loginAsOwner(page, baseURL, admin, env.email);

      await expect(
        page.getByRole("heading", { name: "Lançamentos", level: 1 }),
      ).toBeVisible();
      await expect(page.getByRole("heading", { name: "Novo lançamento" })).toBeVisible();

      // Linha de base dos KPIs: outro ref pode estar rodando no mesmo owner,
      // então o que se prova é o delta de cada passo (123,45 e depois 200,00).
      await page.goto("/");
      await expect(
        page.getByRole("heading", { name: "Seu realizado em números" }),
      ).toBeVisible();
      const baseline = {
        available: await kpiCents(page, "disponível"),
        entries: await kpiCents(page, "entrou"),
        exits: await kpiCents(page, "saiu"),
        net: await kpiCents(page, "sobrou"),
      };
      await page.goto("/lancamentos");
      await expect(page.getByRole("heading", { name: "Novo lançamento" })).toBeVisible();

      // ---------------------------------------------------------------- criar
      await page.fill("#tx-occurred-on", day);
      await page.selectOption("#tx-account", account.id);
      await page.fill("#tx-amount", "123,45");
      await page.selectOption("#tx-direction", "out");
      await page.selectOption("#tx-category", category.id);
      await page.fill("#tx-description", marker);
      await page.fill("#tx-detail", "criado pelo E2E");
      await page.getByRole("button", { name: "Criar lançamento" }).click();

      await expect(page).toHaveURL(/\/lancamentos\?ok=criado$/);
      await expect(page.getByText("Lançamento criado.", { exact: true })).toBeVisible();
      await expect(page.getByText(marker, { exact: true }).first()).toBeVisible();
      await expect(page.getByText("- R$ 123,45").first()).toBeVisible();

      // ------------------------------------------------------------- filtros
      await page.goto("/lancamentos");
      await page.fill("#filter-from", day);
      await page.fill("#filter-to", day);
      await page.selectOption("#filter-account", account.id);
      await page.selectOption("#filter-category", category.id);
      await page.selectOption("#filter-direction", "out");
      await page.getByRole("button", { name: "Filtrar" }).click();

      await expect(page).toHaveURL(/from=2026-12-18/);
      await expect(page).toHaveURL(/to=2026-12-18/);
      await expect(page).toHaveURL(new RegExp(`accountId=${account.id}`));
      await expect(page).toHaveURL(new RegExp(`categoryId=${category.id}`));
      await expect(page).toHaveURL(/direction=out/);
      await expect(
        page.getByRole("heading", { name: "Lançamentos filtrados" }),
      ).toBeVisible();
      // O total do filtro é o que o banco tem para ele — outro run no mesmo
      // dia/conta/categoria entra na conta, e o marcador deste run segue único.
      const expectedFiltered = await countAdmin(admin, {
        from: day,
        to: day,
        accountId: account.id,
        categoryId: category.id,
        direction: "out",
      });
      expect(expectedFiltered).toBeGreaterThanOrEqual(1);
      await expect.poll(() => totalLabel(page)).toBe(expectedTotal(expectedFiltered));

      const filteredRow = page.locator("tbody tr").filter({ hasText: marker });
      await expect(filteredRow).toHaveCount(1);
      await expect(filteredRow).toContainText("- R$ 123,45");
      await expect(filteredRow).toContainText("Comida");

      mkdirSync(dirname(SCREENSHOT), { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: SCREENSHOT, fullPage: true });

      // Trocar só a direção zera o resultado (filtro realmente consulta o banco).
      await page.selectOption("#filter-direction", "in");
      await page.getByRole("button", { name: "Filtrar" }).click();
      await expect(page).toHaveURL(/direction=in/);
      await expect.poll(() => totalLabel(page)).toBe(expectedTotal(0));
      await expect(
        page.getByText("Nenhum lançamento encontrado.", { exact: true }),
      ).toBeVisible();

      // Cada dimensão isolada bate com a contagem do banco.
      const filters = [
        { query: `from=${day}&to=${day}`, admin: { from: day, to: day } },
        { query: `accountId=${account.id}`, admin: { accountId: account.id } },
        { query: `categoryId=${category.id}`, admin: { categoryId: category.id } },
        { query: "direction=in", admin: { direction: "in" as const } },
        { query: "direction=out", admin: { direction: "out" as const } },
      ];
      for (const item of filters) {
        await page.goto(`/lancamentos?${item.query}`);
        const expected = await countAdmin(admin, item.admin);
        await expect
          .poll(() => totalLabel(page), `total for ${item.query}`)
          .toBe(expectedTotal(expected));
      }

      // ------------------------------------------ KPI depois de criar
      await page.goto("/");
      await expect(
        page.getByRole("heading", { name: "Seu realizado em números" }),
      ).toBeVisible();
      await expectKpi(page, "disponível", centsToBrl(baseline.available - 12345));
      await expectKpi(page, "entrou", centsToBrl(baseline.entries));
      await expectKpi(page, "saiu", centsToBrl(baseline.exits + 12345));
      await expectKpi(page, "sobrou", centsToBrl(baseline.net - 12345));

      // --------------------------------------------------------------- editar
      const filterUrl = `/lancamentos?from=${day}&to=${day}&accountId=${account.id}&categoryId=${category.id}&direction=out`;
      await page.goto(filterUrl);
      const rowToEdit = page.locator("tbody tr").filter({ hasText: marker });
      await expect(rowToEdit).toHaveCount(1);
      await rowToEdit.getByRole("link", { name: `Editar ${marker}` }).click();

      await expect(
        page.getByRole("heading", { name: "Editar lançamento" }),
      ).toBeVisible();
      await expect(page.locator("#tx-amount")).toHaveValue("123,45");
      await page.fill("#tx-amount", "200,00");
      await page.fill("#tx-description", edited);
      await page.getByRole("button", { name: "Salvar alterações" }).click();

      await expect(page).toHaveURL(/\/lancamentos\?ok=editado$/);
      await expect(
        page.getByText("Lançamento atualizado.", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText(edited, { exact: true }).first()).toBeVisible();
      await expect(page.getByText("- R$ 200,00").first()).toBeVisible();
      await expect(page.getByText(marker, { exact: true })).toHaveCount(0);

      // ------------------------------------------ KPI depois de editar
      await page.goto("/");
      await expectKpi(page, "disponível", centsToBrl(baseline.available - 20000));
      await expectKpi(page, "entrou", centsToBrl(baseline.entries));
      await expectKpi(page, "saiu", centsToBrl(baseline.exits + 20000));
      await expectKpi(page, "sobrou", centsToBrl(baseline.net - 20000));

      // -------------------------------------------------------------- excluir
      await page.goto(filterUrl);
      const rowToDelete = page.locator("tbody tr").filter({ hasText: edited });
      await expect(rowToDelete).toHaveCount(1);
      page.once("dialog", (dialog) => dialog.accept());
      await rowToDelete.getByRole("button", { name: "Excluir", exact: true }).click();

      await expect(page).toHaveURL(/\/lancamentos\?ok=excluido$/);
      await expect(page.getByText("Lançamento excluído.", { exact: true })).toBeVisible();
      await page.goto(filterUrl);
      await expect(page.locator("tbody tr").filter({ hasText: edited })).toHaveCount(0);
      const remaining = await countAdmin(admin, {
        from: day,
        to: day,
        accountId: account.id,
        categoryId: category.id,
        direction: "out",
      });
      await expect.poll(() => totalLabel(page)).toBe(expectedTotal(remaining));
      if (remaining === 0) {
        await expect(
          page.getByText("Nenhum lançamento encontrado.", { exact: true }),
        ).toBeVisible();
      }

      // --------------------------------- KPI volta à linha de base
      await page.goto("/");
      await expectKpi(page, "disponível", centsToBrl(baseline.available));
      await expectKpi(page, "entrou", centsToBrl(baseline.entries));
      await expectKpi(page, "saiu", centsToBrl(baseline.exits));
      await expectKpi(page, "sobrou", centsToBrl(baseline.net));
    } finally {
      await cleanup();
    }
  });

  test("página fora do intervalo clampa na última em vez de estourar erro", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env || !baseURL) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { count, error } = await admin
      .from("transactions")
      .select("*", { count: "exact", head: true });
    expect(error, "admin count").toBeNull();
    const total = count ?? 0;
    const lastPage25 = Math.max(1, Math.ceil(total / 25));

    await loginAsOwner(page, baseURL, admin, env.email);

    await page.goto("/lancamentos?page=999");
    await expect(
      page.getByRole("heading", { name: "Lançamentos", level: 1 }),
    ).toBeVisible();
    await expect(page.locator("nav[aria-label='Paginação']")).toContainText(
      `página ${lastPage25} de ${lastPage25}`,
    );
    await expect(page.locator("tbody tr").first()).toBeVisible();

    const lastPage100 = Math.max(1, Math.ceil(total / 100));
    await page.goto("/lancamentos?limit=100&page=999");
    await expect(
      page.getByRole("heading", { name: "Lançamentos", level: 1 }),
    ).toBeVisible();
    await expect(page.locator("nav[aria-label='Paginação']")).toContainText(
      `página ${lastPage100} de ${lastPage100}`,
    );
  });

  test("bloqueia edição de perna de transferência e categoria incoerente com a direção", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env || !baseURL) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: transferLeg, error: transferError } = await admin
      .from("transactions")
      .select("id")
      .not("transfer_id", "is", null)
      .limit(1)
      .single();
    expect(transferError, "transfer leg fixture").toBeNull();
    if (!transferLeg) return;

    const { data: account, error: accountError } = await admin
      .from("accounts")
      .select("id")
      .eq("name", "C6")
      .single();
    expect(accountError, "account C6").toBeNull();

    const { data: category, error: categoryError } = await admin
      .from("categories")
      .select("id")
      .eq("name", "comida")
      .eq("direction", "out")
      .single();
    expect(categoryError, "category comida out").toBeNull();
    if (!account || !category) return;

    const marker = `E2E 2.5 bloqueios ${Date.now()}`;
    const cleanup = async () => {
      await admin.from("transactions").delete().eq("description", marker);
    };
    await cleanup();

    try {
      await loginAsOwner(page, baseURL, admin, env.email);

      // Perna de transferência: alerta e nenhum formulário de edição.
      await page.goto(`/lancamentos?editar=${transferLeg.id}`);
      await expect(
        page
          .getByText("Perna de transferência não pode ser editada individualmente.")
          .first(),
      ).toBeVisible();
      await expect(page.getByRole("heading", { name: "Editar lançamento" })).toHaveCount(
        0,
      );
      await expect(page.getByRole("heading", { name: "Novo lançamento" })).toBeVisible();

      // Categoria de saída com direção entrada: o servidor rejeita e nada é gravado.
      await page.goto("/lancamentos");
      await page.fill("#tx-occurred-on", "2026-12-18");
      await page.selectOption("#tx-account", account.id);
      await page.fill("#tx-amount", "10,00");
      await page.selectOption("#tx-direction", "in");
      await page.selectOption("#tx-category", category.id);
      await page.fill("#tx-description", marker);
      await page.getByRole("button", { name: "Criar lançamento" }).click();

      await expect(page.locator("#tx-category-error")).toContainText(
        "não bate com a direção",
      );
      await expect(page).toHaveURL(/\/lancamentos$/);
      const { count: inserted, error: countError } = await admin
        .from("transactions")
        .select("*", { count: "exact", head: true })
        .eq("description", marker);
      expect(countError, "admin count marker").toBeNull();
      expect(inserted ?? 0).toBe(0);
    } finally {
      await cleanup();
    }
  });
});
