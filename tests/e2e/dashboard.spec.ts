import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

/**
 * TASK-2.4 — dashboard `/` after a real Supabase session.
 *
 * The owner signs in through the same `/auth/callback` route the magic link
 * uses (token_hash + type=magiclink), hand-fed from a link generated with the
 * service_role admin API so the test never waits on e-mail delivery. No demo
 * header, no cookie forgery: the session is a real Supabase one and every
 * dashboard read runs under RLS for the allowlisted owner.
 *
 * Asserts the golden numbers from plan §3 (30/11–18/12):
 *   disponível 1.892,56 · entrou 10.247,00 · saiu 8.129,49 · sobrou 2.117,51
 * and saves the screenshot to docs/screenshots/dashboard.png.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/dashboard.png");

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

test.describe("Dashboard `/` (TASK-2.4)", () => {
  test("owner sees the golden KPIs, daily series and category bars after login", async ({
    page,
    baseURL,
  }) => {
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: env.email,
      options: { redirectTo: `${baseURL}/auth/callback?next=%2F` },
    });
    expect(error, "admin.generateLink").toBeNull();
    const tokenHash = data?.properties?.hashed_token;
    expect(tokenHash, "hashed_token").toBeTruthy();
    if (!tokenHash) return;

    await page.goto(
      `/auth/callback?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=%2F`,
    );

    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { name: "Seu realizado em números" }),
    ).toBeVisible({ timeout: 30_000 });

    // Golden numbers, each on its own KPI card (label → value).
    const kpis: [string, string][] = [
      ["disponível", "R$ 1.892,56"],
      ["entrou", "R$ 10.247,00"],
      ["saiu", "R$ 8.129,49"],
      ["sobrou", "R$ 2.117,51"],
    ];
    for (const [label, value] of kpis) {
      const card = page.locator(".card-metric").filter({ hasText: label });
      await expect(card, `KPI ${label}`).toHaveCount(1);
      await expect(card, `KPI ${label}`).toContainText(value);
    }

    // Charts render and are fed by the snapshot (not recomputed in the UI).
    await expect(
      page.getByRole("heading", { name: "Entradas x saídas por dia" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Saídas por categoria" }),
    ).toBeVisible();
    await expect(page.getByRole("img", { name: /Gráfico diário/ })).toBeVisible();
    await expect(
      page
        .locator("#categories-heading")
        .locator("xpath=..")
        .getByRole("listitem")
        .first(),
    ).toBeVisible();

    // ADHD-first focus band: one progress bar, one 2-minute step, real micro-wins.
    const focus = page.getByTestId("focus-panel");
    await expect(focus).toBeVisible();
    await expect(
      focus.getByRole("heading", { name: "Seu progresso e o próximo passo" }),
    ).toBeVisible();
    await expect(focus.getByRole("progressbar")).toBeVisible();
    await expect(focus.getByTestId("next-step-cta")).toBeVisible();
    await expect(focus.getByTestId("micro-wins").locator("li").first()).toBeVisible();

    // Visual charts: sparklines on the KPIs + a donut of exits by category.
    await expect(
      page.getByRole("img", { name: /Entradas por dia no período/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("img", { name: /Sobra acumulada dia a dia/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("img", { name: /Donut de saídas por categoria/ }),
    ).toBeVisible();

    // The carbon theme still holds on the authenticated view.
    await expect(page.locator("html")).toHaveAttribute("data-theme", "carbon");

    mkdirSync(dirname(SCREENSHOT), { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: SCREENSHOT, fullPage: true });
  });
});
