import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E do `/salario` (TASK-5.2).
 *
 * Bloco autenticado com o mesmo login real do dashboard: magic link via
 * service_role trocado em `/auth/callback`, leitura/escrita sob RLS do owner.
 * Critério da task: o formulário com os padrões do holerite de 31/12 calcula
 * líquido R$ 2.422,93 via domínio e persiste o run em `payroll_runs` com o
 * detalhe (bases, alíquota e dedução do IRRF).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/salario.png");

/** Competência fixa do E2E (upsert por competência — re-runs são idempotentes). */
const COMPETENCE_INPUT = "2026-11";
const COMPETENCE_DATE = "2026-11-01";
const COMPETENCE_LABEL = "11/2026";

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
    options: { redirectTo: `${baseURL}/auth/callback?next=%2Fsalario` },
  });
  expect(error, "admin.generateLink").toBeNull();
  const tokenHash = data?.properties?.hashed_token;
  expect(tokenHash, "hashed_token").toBeTruthy();
  if (!tokenHash) throw new Error("missing hashed_token");

  await page.goto(
    `/auth/callback?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=%2Fsalario`,
  );
  await expect(page).toHaveURL(/\/salario/);
}

async function expectLine(
  section: ReturnType<Page["locator"]>,
  label: string,
  value: string,
) {
  const row = section.locator("dl > div").filter({ hasText: label });
  await expect(row, `linha ${label}`).toHaveCount(1);
  await expect(row, `linha ${label}`).toContainText(value);
}

test.describe("Salário `/salario` (TASK-5.2)", () => {
  test("calcula 2.422,93 e persiste o run com detalhes", async ({ page, baseURL }) => {
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Estado limpo para a competência fixa do teste (idempotente entre re-runs).
    await admin.from("payroll_runs").delete().eq("competence", COMPETENCE_DATE);

    await loginAsOwner(page, baseURL ?? "http://localhost:3000", admin, env.email);

    await expect(page.getByRole("heading", { name: "Salário líquido" })).toBeVisible({
      timeout: 30_000,
    });

    // Formulário com os padrões do holerite de 31/12 (plan §3 regra 10).
    const form = page.locator('section[aria-labelledby="payroll-form-heading"]');
    await expect(form.getByLabel("Competência")).toBeVisible();
    await expect(form.getByLabel("Salário bruto (R$)")).toHaveValue("9.500,00");
    await expect(form.getByLabel("Vale (R$)")).toHaveValue("3.800,00");
    await expect(form.getByLabel("Dependentes")).toHaveValue("2");
    await expect(form.getByLabel("Saúde (R$)")).toHaveValue("940,00");
    await expect(form.getByLabel("Dental (R$)")).toHaveValue("21,21");
    await expect(form.getByLabel("Base do IRRF")).toHaveValue("dependent");

    // Calcula e salva via Server Action (domínio + upsert em payroll_runs).
    await form.getByLabel("Competência").fill(COMPETENCE_INPUT);
    await form.getByRole("button", { name: "Calcular e salvar" }).click();

    await expect(page).toHaveURL(/\/salario\?ok=salvo/, { timeout: 30_000 });
    await expect(page.locator('main p[role="status"]')).toContainText(
      "Holerite calculado e salvo no histórico",
    );

    // Último run: líquido golden 2.422,93 com o breakdown completo.
    const latest = page.locator('section[aria-labelledby="payroll-latest-heading"]');
    await expect(
      latest.getByRole("heading", { name: `Líquido ${COMPETENCE_LABEL} · R$ 2.422,93` }),
    ).toBeVisible();
    await expect(latest.getByText("irrf dependentes")).toBeVisible();
    await expectLine(latest, "Salário bruto", "R$ 9.500,00");
    await expectLine(latest, "(−) Vale", "R$ 3.800,00");
    await expectLine(latest, "(−) INSS", "R$ 988,09");
    await expectLine(latest, "(−) IRRF", "R$ 1.327,77");
    await expectLine(latest, "(−) Saúde", "R$ 940,00");
    await expectLine(latest, "(−) Dental", "R$ 21,21");
    await expectLine(latest, "Total de descontos", "R$ 7.077,07");
    await expectLine(latest, "Salário líquido", "R$ 2.422,93");
    // Detalhe persistido (jsonb): bases, alíquota e dedução do IRRF.
    await expect(latest).toContainText("Base IRRF R$ 8.132,73");
    await expect(latest).toContainText("base INSS R$ 8.475,55");
    await expect(latest).toContainText("IRRF 27,5% (− R$ 908,73)");

    // Histórico: linha da competência com o líquido e os descontos.
    const history = page.locator('section[aria-labelledby="payroll-history-heading"]');
    await expect(history.getByRole("heading", { name: "Runs de folha" })).toBeVisible();
    const row = history
      .locator("table.data-table tbody tr")
      .filter({ hasText: COMPETENCE_LABEL });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("R$ 9.500,00");
    await expect(row).toContainText("R$ 3.800,00");
    await expect(row).toContainText("R$ 988,09");
    await expect(row).toContainText("R$ 1.327,77");
    await expect(row).toContainText("R$ 940,00");
    await expect(row).toContainText("R$ 21,21");
    await expect(row).toContainText("R$ 2.422,93");

    // Persistência real em payroll_runs (service_role, fora do RLS).
    const { data: persisted, error: dbError } = await admin
      .from("payroll_runs")
      .select(
        "id, competence, gross_cents, vale_cents, inss_cents, irrf_cents, health_cents, dental_cents, other_deductions_cents, net_cents, detail",
      )
      .eq("competence", COMPETENCE_DATE)
      .single();
    expect(dbError, "payroll_runs select").toBeNull();
    expect(persisted).toMatchObject({
      competence: COMPETENCE_DATE,
      gross_cents: 950_000,
      vale_cents: 380_000,
      inss_cents: 98_809,
      irrf_cents: 132_777,
      health_cents: 94_000,
      dental_cents: 2_121,
      other_deductions_cents: 0,
      net_cents: 242_293,
    });
    // Detalhes jsonb gravados junto com o run.
    expect(persisted?.detail).toMatchObject({
      irrfMode: "dependent",
      inssBaseCents: 847_555,
      irrfBaseCents: 813_273,
      irrfRateBps: 2_750,
      irrfBracketDeductionCents: 90_873,
      totalDeductionsCents: 707_707,
    });

    mkdirSync(dirname(SCREENSHOT), { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: SCREENSHOT, fullPage: true });
  });
});
