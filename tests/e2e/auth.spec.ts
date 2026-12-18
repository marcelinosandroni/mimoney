import { expect, test } from "@playwright/test";

test.describe("Single-user login (TASK-2.3)", () => {
  test("every internal route without a session redirects to /login", async ({ page }) => {
    for (const path of [
      "/app",
      "/lancamentos",
      "/previsao",
      "/salario",
      "/contas",
      "/importar",
      "/config",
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

  test("a non-owner e-mail is rejected by the allowlist before any magic link", async ({
    page,
  }) => {
    await page.goto("/login");
    await page.fill('input[name="email"]', "intruder@example.com");
    await page.click('button[type="submit"]');

    await expect(
      page.getByText("Este e-mail não está autorizado a entrar.").first(),
    ).toBeVisible();
    // Still on the login screen: no session was created.
    await page.goto("/app");
    await expect(page).toHaveURL(/\/login\?next=%2Fapp$/);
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
