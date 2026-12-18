import { expect, test } from "@playwright/test";

test.describe("Public landing", () => {
  test("renders hero, capability cards and stack chips", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("MiMoney").first()).toBeVisible();

    // Asserted by section labels, not by numbers: the shell makes no numeric
    // claims until the domain reads them from the ledger (Phase 2).
    await expect(page.getByText("Ledger único")).toBeVisible();
    await expect(page.getByText("Contas e dívidas")).toBeVisible();
    await expect(page.getByText("Next.js 16")).toBeVisible();
    await expect(page.getByText("Tecnologia em produção")).toBeVisible();
  });

  test("answers 200 at the root", async ({ page }) => {
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);
  });
});

test.describe("App area", () => {
  test("redirects an unauthenticated visitor to /login with the original target", async ({
    page,
  }) => {
    await page.goto("/app");

    await expect(page).toHaveURL(/\/login\?next=%2Fapp$/);
    await expect(page.getByRole("heading", { name: "Entrar no MiMoney" })).toBeVisible();
  });
});

test.describe("Theme (dark only)", () => {
  // MiMoney ships ONE palette: Matrix, server-rendered as data-theme="matrix"
  // on <html>. No switcher, no boot script, no light mode.
  test("pins the matrix palette on <html> with no switcher or boot script", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page.locator("html")).toHaveAttribute("data-theme", "matrix");
    await expect(page.getByRole("button", { name: /switch theme/i })).toHaveCount(0);
    await expect(page.locator('script[src="/theme-init.js"]')).toHaveCount(0);

    const boot = await page.request.get("/theme-init.js");
    expect(boot.status()).toBe(404);
  });

  test("applies the matrix tokens: black ground, green text, error red, Manrope + JetBrains Mono", async ({
    page,
  }) => {
    await page.goto("/");

    const tokens = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const body = getComputedStyle(document.body);
      const mono = document.querySelector(".font-mono, .label-mono");
      return {
        bodyBg: body.backgroundColor,
        bodyColor: body.color,
        bodyFont: body.fontFamily,
        monoFont: mono ? getComputedStyle(mono).fontFamily : "",
        error: root.getPropertyValue("--color-error").trim(),
        secondary: root.getPropertyValue("--color-text-secondary").trim(),
        muted: root.getPropertyValue("--color-text-muted").trim(),
        base: root.getPropertyValue("--color-surface-base").trim(),
      };
    });

    expect(tokens.bodyBg).toBe("rgb(0, 0, 0)");
    expect(tokens.bodyColor).toBe("rgb(57, 255, 122)");
    expect(tokens.bodyFont).toMatch(/Manrope/i);
    expect(tokens.monoFont).toMatch(/JetBrains Mono/i);
    // The minifier folds #000000 to #000; both are the same black.
    expect(tokens.base.toLowerCase()).toMatch(/^#000(000)?$/);
    expect(tokens.error.toLowerCase()).toBe("#ff6b6b");
    expect(tokens.secondary.toLowerCase()).toBe("#2fbf60");
    expect(tokens.muted.toLowerCase()).toBe("#1f8040");
  });
});

test.describe("App identity", () => {
  // The generated app used to ship with no public/ directory at all: no
  // favicon, no apple-touch-icon, no manifest — the browser showed a default
  // globe on a tab the developer would keep open all day, and the app was not
  // installable. A first glance is the whole first impression of a product.
  test("links the icons and the manifest, and every asset answers 200", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute(
      "href",
      /favicon-32\.png|icon\.svg/,
    );
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);

    for (const asset of [
      "/favicon-32.png",
      "/apple-touch-icon.png",
      "/icon-192.png",
      "/icon-512.png",
      "/icon.svg",
      "/manifest.webmanifest",
    ]) {
      const response = await page.request.get(asset);
      expect(response.status(), `${asset} must be served — the layout links it`).toBe(
        200,
      );
    }
  });
});

test.describe("Errors", () => {
  test("404 returns the not-found page", async ({ page }) => {
    const response = await page.goto("/route-that-does-not-exist");
    expect(response?.status()).toBe(404);
    await expect(page.getByText("Resource not found")).toBeVisible();
  });
});
