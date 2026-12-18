import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E do `/contas` (TASK-6.1).
 *
 * Bloco autenticado com o mesmo login real do dashboard: magic link via
 * service_role trocado em `/auth/callback`, leitura sob RLS do owner.
 * Critério da task: lista os 37 itens agrupados por status e ordenados por
 * prioridade, filtro `?status=` e painel fora do caixa (§3.8) que nunca entra
 * no saldo nem nos KPIs (dashboard e previsão seguem os golden numbers).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/contas.png");

const TOTAL_BILLS = 37;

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

async function loginAsOwner(
  page: Page,
  baseURL: string,
  admin: Admin,
  email: string,
  next: string,
) {
  const nextParam = encodeURIComponent(next);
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
  await expect(page).toHaveURL(new RegExp(`${next.replace("/", "\\/")}`));
}

function billRowsIn(page: Page, status: string) {
  return page.locator(`section[data-status="${status}"] ul > li`);
}

test.describe("Contas `/contas` (TASK-6.1)", () => {
  test("lista os 37 itens por status/prioridade e isola o fora do caixa dos KPIs", async ({
    page,
    baseURL,
  }) => {
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await loginAsOwner(
      page,
      baseURL ?? "http://localhost:3000",
      admin,
      env.email,
      "/contas",
    );

    await expect(page.getByRole("heading", { name: "Contas e dívidas" })).toBeVisible({
      timeout: 30_000,
    });

    // 37 itens, todos em grupos de status (nenhuma bill some nem duplica).
    await expect(page.getByText("37 títulos agrupados por status")).toBeVisible();
    const rows = page.locator("section[data-status] ul > li");
    await expect(rows).toHaveCount(TOTAL_BILLS);

    // Os 7 status aparecem como grupos; soma dos grupos = 37.
    const statuses = [
      "aberto",
      "a_renegociar",
      "retido",
      "condicional",
      "recebido",
      "pago",
      "zerado",
    ];
    for (const status of statuses) {
      await expect(
        page.locator(`section[data-status="${status}"]`),
        `grupo ${status}`,
      ).toBeVisible();
    }
    await expect(page.locator("section[data-status]")).toHaveCount(statuses.length);

    // Cada bill do banco aparece exatamente uma vez na lista (37 linhas, 37 bills).
    const dbBills = await admin.from("bills").select("id, description");
    expect(dbBills.error).toBeNull();
    const dbRows = dbBills.data ?? [];
    expect(dbRows).toHaveLength(TOTAL_BILLS);
    const descriptionCol = page.locator("section[data-status] ul > li");
    const rowTexts = await descriptionCol.allInnerTexts();
    for (const row of dbRows) {
      const needle = row.description as string;
      expect(
        rowTexts.some((text) => text.includes(needle)),
        `bill "${needle}" listada`,
      ).toBe(true);
    }

    // Grupo aberto: P1 primeiro, depois P2 e P3; P1 ordenado por vencimento.
    const aberto = billRowsIn(page, "aberto");
    await expect(aberto.first()).toContainText("Carne de porco");
    await expect(aberto.first()).toContainText("P1 · máxima");
    await expect(aberto.first()).toContainText("vence 19/12/2026");
    // `innerText` aplica `text-transform: uppercase` do `.label-mono`; normaliza.
    const abertoLabels = (await aberto.allInnerTexts()).map((text) =>
      text.replace(/\s+/g, " ").toLowerCase(),
    );
    const rank = (text: string) =>
      text.includes("p1 · máxima") ? 1 : text.includes("p2 · média") ? 2 : 3;
    const ranks = abertoLabels.map(rank);
    for (let i = 1; i < ranks.length; i += 1) {
      expect(ranks[i], `prioridade da linha ${i} vs anterior`).toBeGreaterThanOrEqual(
        ranks[i - 1] ?? 1,
      );
    }
    expect(ranks[0]).toBe(1);
    expect(ranks[ranks.length - 1]).toBe(3);
    // Dentro do P1: comida-porco (19/12) vem antes de salario-31 (31/12) e acordo-criminal (15/01/2027).
    const p1Texts = abertoLabels.filter((text) => rank(text) === 1);
    expect(p1Texts[0]).toContain("carne de porco");
    expect(p1Texts[0]).toContain("vence 19/12/2026");
    expect(p1Texts.findIndex((text) => text.includes("salário líquido"))).toBeGreaterThan(
      0,
    );
    expect(p1Texts.some((text) => text.includes("vence 15/01/2027"))).toBe(true);

    // Filtro por status via `?status=retido`: 2 de 37, só o grupo retido.
    const nav = page.getByRole("navigation", { name: "Filtrar contas por status" });
    await nav.getByRole("link", { name: /^Retido/ }).click();
    await expect(page).toHaveURL(/\/contas\?status=retido/);
    await expect(page.getByRole("heading", { name: /Status: Retido/ })).toBeVisible();
    await expect(page.getByText("2 de 37 títulos")).toBeVisible();
    await expect(page.locator("section[data-status]")).toHaveCount(1);
    await expect(page.locator("section[data-status]")).toHaveAttribute(
      "data-status",
      "retido",
    );
    await expect(billRowsIn(page, "retido")).toHaveCount(2);
    const retidoText = (await billRowsIn(page, "retido").allInnerTexts()).map((text) =>
      text.toLowerCase(),
    );
    expect(retidoText.some((text) => text.includes("acordo trabalhista"))).toBe(true);
    expect(retidoText.some((text) => text.includes("valor retido das contas"))).toBe(
      true,
    );
    await expect(billRowsIn(page, "retido").first()).toContainText("R$ 8.500,00");
    await expect(billRowsIn(page, "retido").nth(1)).toContainText("R$ 6.500,00");

    await nav.getByRole("link", { name: /^Todos/ }).click();
    await expect(page).toHaveURL(/\/contas$/);
    await expect(rows).toHaveCount(TOTAL_BILLS);

    // Painel fora do caixa: 4 blocos da regra §3.8, separado da lista e sem KPI.
    const panel = page.locator('section[data-outside-cash="panel"]');
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("heading", { name: "Compromissos fora do caixa" }),
    ).toBeVisible();
    await expect(panel.getByText("nunca entram no saldo nem nos KPIs")).toBeVisible();
    await expect(panel.getByText("não entra no saldo", { exact: true })).toBeVisible();
    await expect(page.locator(".card-metric")).toHaveCount(0);

    const blocks = panel.locator("article[data-outside-cash]");
    await expect(blocks).toHaveCount(4);
    const keys = await blocks.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-outside-cash")),
    );
    expect(keys).toEqual(["bloqueados", "calotes", "condicional", "recebivel"]);

    const bloqueados = panel.locator('article[data-outside-cash="bloqueados"]');
    await expect(bloqueados).toContainText("R$ 17.500,00");
    await expect(bloqueados).toContainText("Acordo trabalhista retido");
    await expect(bloqueados).toContainText("R$ 11.000,00");
    await expect(bloqueados).toContainText("Valor retido das contas (judicial)");
    await expect(bloqueados).toContainText("R$ 6.500,00");

    const calotes = panel.locator('article[data-outside-cash="calotes"]');
    await expect(calotes).toContainText("R$ 14.400,00 – R$ 14.600,00");
    await expect(calotes).toContainText("Aluguel dezembro");
    await expect(calotes).toContainText("Caução aluguel");
    await expect(calotes).toContainText("Energia elétrica");

    const condicional = panel.locator('article[data-outside-cash="condicional"]');
    await expect(condicional).toContainText("R$ 9.300,00");
    await expect(condicional).toContainText("Empréstimo carro em garantia");

    const recebivel = panel.locator('article[data-outside-cash="recebivel"]');
    await expect(recebivel).toContainText("R$ 2.700,00 – R$ 3.240,00");
    await expect(recebivel).toContainText("comprador Leandro");

    await expect(
      panel.getByText("total fora do caixa (informativo) R$ 43.900,00 – R$ 44.640,00"),
    ).toBeVisible();

    mkdirSync(dirname(SCREENSHOT), { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: SCREENSHOT, fullPage: true });

    // KPI isolado: nenhum valor fora do caixa entra no saldo (dashboard) nem na previsão.
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Seu realizado em números" }),
    ).toBeVisible({ timeout: 30_000 });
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
      await expect(card, `KPI ${label} sem fora do caixa`).not.toContainText(
        /43\.900|44\.640|17\.500|14\.500|9\.300/,
      );
    }

    await page.goto("/previsao");
    await expect(page.getByRole("heading", { name: "Previsão até 31/12" })).toBeVisible({
      timeout: 30_000,
    });
    const totalCard = page.locator(".card-metric").filter({ hasText: "total 31/12" });
    await expect(totalCard).toHaveCount(1);
    await expect(totalCard).toContainText("R$ 7.915,49");
    const dinheiroCard = page
      .locator(".card-metric")
      .filter({ hasText: "dinheiro 31/12" });
    await expect(dinheiroCard).toContainText("R$ 3.915,49");
  });
});
