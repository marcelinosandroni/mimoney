import { defineConfig, devices } from "@playwright/test";

/**
 * E2E runs against the PRODUCTION BUILD by default.
 *
 * `next dev` does not minify, does not run the same render path, and hides
 * bugs that only appear after the build. A green E2E against dev is not proof
 * the build works.
 *
 * Override for a fast inner loop:
 *   E2E_TARGET=dev npm run test:e2e
 */
const target = process.env.E2E_TARGET === "dev" ? "dev" : "build";
const port = Number(process.env.PORT ?? 3000);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  // One worker in CI: every spec hits the same live Supabase row set, and
  // Playwright's default worker count grows with the runner's CPUs.
  workers: process.env.CI ? 1 : undefined,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  // `contas-pagar.spec.ts` (pagar/receber), `lancamentos.spec.ts` (CRUD),
  // `estorno-transferencia.spec.ts` (pareamento de estorno + transferência) e
  // `importar.spec.ts` (reabre a bill das galinhas para a conciliação §3.14 e
  // grava lotes) mudam estado compartilhado e conferem os golden numbers/
  // contagens. Rodam DEPOIS de todos os specs read-only, em cadeia (um por
  // vez), para não disputar os golden numbers em paralelo entre browsers.
  projects: [
    {
      name: "chromium",
      testIgnore: /(contas-pagar|lancamentos|estorno-transferencia|importar)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      testIgnore: /(contas-pagar|lancamentos|estorno-transferencia|importar)\.spec\.ts/,
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "contas-pagar-chromium",
      testMatch: /contas-pagar\.spec\.ts/,
      dependencies: ["chromium"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "contas-pagar-firefox",
      testMatch: /contas-pagar\.spec\.ts/,
      dependencies: ["contas-pagar-chromium"],
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "lancamentos-crud-chromium",
      testMatch: /lancamentos\.spec\.ts/,
      dependencies: ["contas-pagar-firefox"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "estorno-transferencia-chromium",
      testMatch: /estorno-transferencia\.spec\.ts/,
      dependencies: ["lancamentos-crud-chromium"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "lancamentos-crud-firefox",
      testMatch: /lancamentos\.spec\.ts/,
      dependencies: ["firefox", "estorno-transferencia-chromium"],
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "estorno-transferencia-firefox",
      testMatch: /estorno-transferencia\.spec\.ts/,
      dependencies: ["lancamentos-crud-firefox"],
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "importar-chromium",
      testMatch: /importar\.spec\.ts/,
      dependencies: ["estorno-transferencia-firefox"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command:
      target === "build"
        ? `npm run build && npx next start -p ${port}`
        : `npm run dev -- -p ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
