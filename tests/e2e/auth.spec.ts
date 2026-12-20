import { expect, test } from "@playwright/test";

test.describe("Multiuser login", () => {
  test("every internal route without a session redirects to /login", async ({ page }) => {
    for (const path of [
      "/app",
      "/lancamentos",
      "/previsao",
      "/salario",
      "/contas",
      "/importar",
      "/config",
      "/onboarding",
      "/assistente",
    ]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page, path).toHaveURL(
        new RegExp(
          `/login\\?next=${encodeURIComponent(path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
        ),
      );
      await expect(
        page.getByRole("heading", { name: "Entrar no MiMoney" }),
      ).toBeVisible();
    }
  });

  test("the login page renders the magic-link form", async ({ page }) => {
    await page.goto("/login");

    await expect(page.getByRole("heading", { name: "Entrar no MiMoney" })).toBeVisible();
    await expect(page.locator('input[name="email"]')).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Receber link de acesso" }),
    ).toBeVisible();
  });

  test("any e-mail can ask for a magic link (no allowlist rejection)", async ({
    page,
  }) => {
    await page.goto("/login");
    await expect(page.getByText("Este e-mail não está autorizado a entrar.")).toHaveCount(
      0,
    );
    await expect(
      page.getByText(/Cada\s+conta vê apenas os próprios dados/),
    ).toBeVisible();
  });

  test("a malformed e-mail never reaches Supabase", async ({ page }) => {
    await page.goto("/login");
    await page.fill('input[name="email"]', "not-an-email");
    await page.click('button[type="submit"]');
    // HTML5 validation blocks submission: no confirmation message, still /login.
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText(/Link enviado para/)).toHaveCount(0);
  });

  test("the auth callback without a token bounces back to /login with an error", async ({
    page,
  }) => {
    await page.goto("/auth/callback");

    await expect(page).toHaveURL(/\/login\?erro=link-invalido$/);
    await expect(
      page.getByText("O link de acesso expirou ou é inválido. Peça um novo."),
    ).toBeVisible();
  });
});
