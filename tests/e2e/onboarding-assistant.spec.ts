import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * TASK t_7d4984d7 — onboarding + per-user assistant.
 *
 * Owner block: real magic-link session, `/assistente` renders insights from the
 * owner's own rows and the chat answers with real numbers (rules fallback when
 * no AI key is configured).
 *
 * Multiuser block: a brand-new temp user lands on `/onboarding`, saves the
 * profile, reaches the dashboard and the assistant greets them with their
 * name; a second temp user who skips onboarding sees no profile. Temp users are
 * deleted via the admin API.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SHOTS = resolve(ROOT, "docs/screenshots");

interface Env {
  url: string;
  serviceKey: string;
  email: string;
}

function loadEnv(): Env | null {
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

/**
 * O Supabase é compartilhado por todo ref em CI: um `generateLink` de outro run
 * rotaciona o token único e o callback cai em `/login?erro=link-invalido`. Pedir
 * um link novo e repetir é mais honesto do que falhar pela corrida do vizinho.
 */
async function signInWithMagicLink(
  page: Page,
  baseURL: string,
  admin: SupabaseClient,
  email: string,
  next: string,
) {
  const attempts = 4;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const { data, error } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: {
        redirectTo: `${baseURL}/auth/callback?next=${encodeURIComponent(next)}`,
      },
    });
    expect(error, "admin.generateLink").toBeNull();
    const tokenHash = data?.properties?.hashed_token;
    expect(tokenHash, "hashed_token").toBeTruthy();
    if (!tokenHash) throw new Error("missing hashed_token");
    await page.goto(
      `/auth/callback?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=${encodeURIComponent(next)}`,
    );
    if (!page.url().includes("erro=link-invalido")) return;
  }
}

function todaySaoPaulo(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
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

/**
 * O disponível que o assistente cita vem de `computeBalance` com asOf = hoje:
 * abertura + transações (in soma, out subtrai) das contas de caixa/banco que
 * são usáveis e não estão fora do saldo. Ler do banco mantém a asserção real
 * mesmo quando outro ref mexe nas linhas do owner em paralelo.
 */
async function expectedAvailableCents(admin: SupabaseClient): Promise<number> {
  const today = todaySaoPaulo();
  const [accountsResult, rowsResult] = await Promise.all([
    admin.from("accounts").select("id, kind, usable, outside_balance, opening_cents"),
    admin
      .from("transactions")
      .select("account_id, direction, amount_cents")
      .lte("occurred_on", today),
  ]);
  expect(accountsResult.error, "accounts").toBeNull();
  expect(rowsResult.error, "transactions").toBeNull();
  const rows = rowsResult.data ?? [];
  let available = 0;
  for (const account of accountsResult.data ?? []) {
    if (
      account.kind === "card" ||
      account.usable === false ||
      account.outside_balance === true
    ) {
      continue;
    }
    let balance = account.opening_cents ?? 0;
    for (const row of rows) {
      if (row.account_id !== account.id) continue;
      balance += row.direction === "in" ? row.amount_cents : -row.amount_cents;
    }
    available += balance;
  }
  return available;
}

/**
 * The Matrix opener is fixed in the bottom-right corner, and on a phone it lands on top
 * of the assistant's "Perguntar" button — the click is swallowed and the test times out
 * with nothing visibly wrong. Pressing the notice's × is the same move a visitor makes,
 * and a locator handler runs it only while the notice is actually on screen, so the
 * race with the notice appearing (or leaving on its own) does not decide the test.
 */
async function dismissMatrixOpener(page: Page) {
  await page.addLocatorHandler(page.getByTestId("matrix-notice"), async (notice) => {
    await notice
      .getByRole("button", { name: "dispensar" })
      .click({ timeout: 2_000 })
      .catch(() => {});
  });
}

test.describe("Owner assistant + profile edit (t_7d4984d7)", () => {
  test("dashboard shows the assistant teaser and /assistente answers with real numbers", async ({
    page,
    baseURL,
  }) => {
    const env = loadEnv();
    test.skip(!env, "Needs .env.local");
    if (!env || !baseURL) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    await dismissMatrixOpener(page);
    await signInWithMagicLink(page, baseURL, admin, env.email, "/");
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { name: "Seu realizado em números" }),
    ).toBeVisible({ timeout: 30_000 });
    const teaser = page.getByTestId("assistant-teaser");
    await expect(teaser).toBeVisible();
    await teaser.getByRole("link", { name: "Abrir assistente" }).click();

    await expect(page).toHaveURL(/\/assistente$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId("assistant-insights")).toBeVisible();
    await expect(page.getByTestId("assistant-insights")).toContainText("R$");

    // Focus band + visual charts on the assistant.
    const assistantFocus = page.getByTestId("assistant-focus");
    await expect(assistantFocus).toBeVisible();
    await expect(assistantFocus.getByRole("progressbar")).toBeVisible();
    await expect(assistantFocus.getByTestId("next-step-cta")).toBeVisible();
    await expect(page.getByTestId("assistant-charts")).toBeVisible();
    await expect(
      page.getByRole("img", { name: /Sobra acumulada nos últimos 30 dias/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("img", { name: /Donut de saídas por categoria/ }),
    ).toBeVisible();

    // Ask a real question: fallback rules (no AI key) must cite the owner's balance.
    await page
      .getByLabel("Pergunta ao assistente")
      .fill("Qual é o meu saldo disponível?");
    await page.getByRole("button", { name: "Perguntar" }).click();
    const reply = page.locator('ul[aria-live="polite"] li').first();
    await expect(reply).toBeVisible({ timeout: 30_000 });
    // "Responde com números reais": o valor citado tem que ser o disponível
    // que o banco tem agora — não um golden que outro run em CI pode mover.
    await expect
      .poll(
        async () => {
          const text = (await reply.textContent()) ?? "";
          return text.includes(centsToBrl(await expectedAvailableCents(admin)));
        },
        {
          message: "assistant reply cites the owner's current available balance",
          timeout: 15_000,
        },
      )
      .toBe(true);

    mkdirSync(SHOTS, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: resolve(SHOTS, "assistant-1440.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: resolve(SHOTS, "assistant-390.png"), fullPage: true });

    // /config exposes the onboarding profile edit panel.
    await page.goto("/config");
    await expect(page.getByRole("heading", { name: "Dados do onboarding" })).toBeVisible({
      timeout: 30_000,
    });
  });
});

test.describe("Multiuser onboarding", () => {
  test("new user lands on onboarding, saves profile and assistant uses it", async ({
    page,
    baseURL,
  }) => {
    const env = loadEnv();
    expect(env, "Needs .env.local").toBeTruthy();
    if (!env || !baseURL) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000)}`;
    const email = `e2e-onb-${suffix}@mimoney.test`;
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: `Probe#${suffix}`,
      email_confirm: true,
    });
    expect(createError, "admin.createUser").toBeNull();
    const userId = created.user?.id;
    expect(userId).toBeTruthy();
    if (!userId) return;

    try {
      await dismissMatrixOpener(page);
      await signInWithMagicLink(page, baseURL, admin, email, "/");
      await expect(page).toHaveURL(/\/onboarding$/, { timeout: 30_000 });
      await expect(
        page.getByRole("heading", { name: "Vamos organizar sua vida financeira." }),
      ).toBeVisible();

      mkdirSync(SHOTS, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({
        path: resolve(SHOTS, "onboarding-1440.png"),
        fullPage: true,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: resolve(SHOTS, "onboarding-390.png"),
        fullPage: true,
      });

      await page.getByLabel("Como quer ser chamado(a)").fill("E2E Boas Vindas");
      await page.getByLabel("Idade (opcional)").fill("34");
      await page.getByLabel("Situação civil").selectOption("stable_union");
      await page.getByLabel("Pessoas na casa").fill("3");
      await page
        .getByLabel("Quem contribui para a renda (opcional)")
        .fill("eu e meu companheiro");
      await page.getByLabel("Renda mensal aproximada (opcional)").fill("5000,00");
      await page.getByLabel("Economizar").check();
      await page.getByLabel("Sair das dívidas").check();
      await page.getByLabel("Canal de avisos").selectOption("whatsapp");
      await page.getByRole("button", { name: "Salvar e abrir meu painel" }).click();

      await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
      await expect(
        page.getByRole("heading", { name: "Seu realizado em números" }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("assistant-teaser")).toContainText("E2E Boas Vindas");

      // Onboarding never shows again once the profile exists.
      await page.goto("/onboarding");
      await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });

      // The assistant reads the saved profile + has no financial data yet.
      await page.goto("/assistente");
      await expect(
        page.getByRole("heading", { name: "Olá, E2E Boas Vindas." }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByText("Objetivos: Economizar · Sair das dívidas"),
      ).toBeVisible();
      await page
        .getByLabel("Pergunta ao assistente")
        .fill("Qual plano para os meus objetivos?");
      await page.getByRole("button", { name: "Perguntar" }).click();
      const reply = page.locator('ul[aria-live="polite"] li').first();
      await expect(reply).toBeVisible({ timeout: 30_000 });
      await expect(reply).toContainText("R$ 1.000,00");
    } finally {
      await admin.auth.admin.deleteUser(userId);
    }
  });

  test("skip onboarding: a second new user never sees the first user's profile", async ({
    page,
    baseURL,
  }) => {
    const env = loadEnv();
    expect(env, "Needs .env.local").toBeTruthy();
    if (!env || !baseURL) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000)}`;
    const email = `e2e-skip-${suffix}@mimoney.test`;
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: `Probe#${suffix}`,
      email_confirm: true,
    });
    expect(createError, "admin.createUser").toBeNull();
    const userId = created.user?.id;
    expect(userId).toBeTruthy();
    if (!userId) return;

    try {
      await dismissMatrixOpener(page);
      await signInWithMagicLink(page, baseURL, admin, email, "/");
      await expect(page).toHaveURL(/\/onboarding$/, { timeout: 30_000 });
      await page.getByRole("button", { name: "Pular por agora" }).click();
      await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
      await expect(
        page.getByRole("heading", { name: "Seu realizado em números" }),
      ).toBeVisible({ timeout: 30_000 });

      // Skipped counts as onboarded: /onboarding bounces back to the dashboard.
      await page.goto("/onboarding");
      await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });

      // No name and no other user's profile leaks into the assistant.
      await page.goto("/assistente");
      await expect(
        page.getByRole("heading", { name: "Seu assistente financeiro" }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("E2E Boas Vindas")).toHaveCount(0);
      await expect(
        page.getByText(centsToBrl(await expectedAvailableCents(admin))),
      ).toHaveCount(0);
    } finally {
      await admin.auth.admin.deleteUser(userId);
    }
  });
});
