import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E do `/previsao` (TASK-5.1).
 *
 * Bloco autenticado com o mesmo login real do dashboard: magic link via
 * service_role trocado em `/auth/callback`, leitura sob RLS do owner.
 * Critério da task: total de 31/12 em R$ 7.915,49 (golden) e R$ 7.815,49
 * com o toggle de arroz (−R$ 100); VA e POD em linha própria, sem VR.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/previsao.png");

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
  const { data, error } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
    options: { redirectTo: `${baseURL}/auth/callback?next=%2Fprevisao` },
  });
  expect(error, "admin.generateLink").toBeNull();
  const tokenHash = data?.properties?.hashed_token;
  expect(tokenHash, "hashed_token").toBeTruthy();
  if (!tokenHash) throw new Error("missing hashed_token");

  await page.goto(
    `/auth/callback?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=%2Fprevisao`,
  );
  await expect(page).toHaveURL(/\/previsao/);
}

async function expectKpi(page: Page, label: string, value: string) {
  const card = page.locator(".card-metric").filter({ hasText: label });
  await expect(card, `KPI ${label}`).toHaveCount(1);
  await expect(card, `KPI ${label}`).toContainText(value);
}

test.describe("Previsão `/previsao` (TASK-5.1)", () => {
  test("golden 7.915,49, toggle arroz 7.815,49 e cartões VA/POD em linha própria", async ({
    page,
    baseURL,
  }) => {
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await loginAsOwner(page, baseURL ?? "http://localhost:3000", admin, env.email);

    await expect(page.getByRole("heading", { name: "Previsão até 31/12" })).toBeVisible({
      timeout: 30_000,
    });

    // Golden anchor: dinheiro 3.915,49 + cartões 4.000,00 = total 7.915,49.
    await expectKpi(page, "total 31/12", "R$ 7.915,49");
    await expectKpi(page, "dinheiro 31/12", "R$ 3.915,49");
    await expectKpi(page, "cartões (fora do dinheiro)", "R$ 4.000,00");

    // Tabela dia a dia 19/12 → 31/12 com saldo acumulado (13 dias).
    await expect(
      page.getByRole("heading", { name: /19\/12 → 31\/12 · saldo acumulado/ }),
    ).toBeVisible();
    const table = page.locator("table.data-table");
    await expect(table).toBeVisible();
    const rows = table.locator("tbody tr");
    await expect(rows).toHaveCount(13);
    await expect(rows.first()).toContainText("19/12");
    await expect(rows.last()).toContainText("31/12");
    await expect(rows.last()).toContainText("R$ 3.915,49");

    // Waterfall: barras do disponível ao total, cartões em barras próprias.
    const waterfall = page.locator('section[aria-labelledby="waterfall-heading"]');
    await expect(waterfall).toBeVisible();
    await expect(waterfall.getByText("Disponível hoje")).toBeVisible();
    await expect(waterfall.getByText("Saídas no período")).toBeVisible();
    await expect(waterfall.getByText("VA (cartão)")).toBeVisible();
    await expect(waterfall.getByText("POD (cartão)")).toBeVisible();
    await expect(waterfall.getByText("Total previsto")).toBeVisible();
    await expect(waterfall).toContainText("R$ 7.915,49");

    // Cartões em linha própria: VA e POD separados; VR não existe.
    const cards = page.locator('section[aria-labelledby="cards-heading"]');
    await expect(
      cards.getByRole("heading", { name: "VA e POD não são dinheiro" }),
    ).toBeVisible();
    const items = cards.locator("ul > li");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("VA · cartão 5011");
    await expect(items.nth(0)).toContainText("R$ 2.000,00");
    await expect(items.nth(1)).toContainText("POD · cartão 7059");
    await expect(items.nth(1)).toContainText("R$ 2.000,00");
    await expect(cards).not.toContainText(/VR/);
    // Os cartões nunca entram na tabela do saldo em dinheiro.
    await expect(table).not.toContainText(/VA|POD|cart/i);

    // Toggle arroz −R$ 100 → 7.815,49 (e −R$ 60 → 7.855,49).
    await page.getByRole("button", { name: "Faltar arroz −R$ 100" }).click();
    await expect(
      page.getByRole("button", { name: "Faltar arroz −R$ 100" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expectKpi(page, "total 31/12", "R$ 7.815,49");
    await expectKpi(page, "dinheiro 31/12", "R$ 3.815,49");
    await expect(waterfall).toContainText("R$ 7.815,49");

    await page.getByRole("button", { name: "Faltar arroz −R$ 60" }).click();
    await expectKpi(page, "total 31/12", "R$ 7.855,49");
    await expectKpi(page, "dinheiro 31/12", "R$ 3.855,49");

    // Volta ao golden.
    await page.getByRole("button", { name: "Sem faltar" }).click();
    await expectKpi(page, "total 31/12", "R$ 7.915,49");
    await expectKpi(page, "dinheiro 31/12", "R$ 3.915,49");

    mkdirSync(dirname(SCREENSHOT), { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: SCREENSHOT, fullPage: true });
  });
});
