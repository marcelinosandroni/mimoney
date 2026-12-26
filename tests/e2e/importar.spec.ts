import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E do `/importar` (TASK-6.3).
 *
 * Bloco autenticado com o login real (magic link via service_role trocado em
 * `/auth/callback`), leitura/escrita sob RLS do owner, contra o build de
 * produção e o Supabase real. Critério da task: reimportar a fixture Caixa →
 * 0 inseridas, 70 duplicadas e relatório visível; a bill das galinhas
 * (`galinhas-jean`, R$ 110,00) é conciliada como paga (§3.14) apontando para a
 * saída já existente de 18/12 — sem criar uma segunda saída — e o valor não
 * entra na previsão (golden R$ 7.915,49). Depois reimporta a fixture Alelo
 * (0 inseridas, 66 duplicadas) e restaura o estado do banco no `finally`.
 *
 * Este spec muda estado compartilhado (reabre a bill das galinhas para a
 * conciliação e grava dois lotes em `import_batches`), por isso roda na cadeia
 * serializada dos specs mutáveis (ver `playwright.config.ts`).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURES = resolve(ROOT, "tests/fixtures/financeiro");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/importar.png");

const GALINHAS_BILL_ID = "galinhas-jean";
const TOTAL_BILLS = 41;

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
  const nextParam = encodeURIComponent("/importar");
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
  await expect(page).toHaveURL(/\/importar/);
}

async function countTransactions(admin: Admin): Promise<number> {
  const { count, error } = await admin
    .from("transactions")
    .select("*", { count: "exact", head: true });
  expect(error, "admin count transactions").toBeNull();
  return count ?? 0;
}

async function jean110Transactions(
  admin: Admin,
): Promise<{ id: string; occurred_on: string }[]> {
  const { data, error } = await admin
    .from("transactions")
    .select("id, occurred_on")
    .eq("direction", "out")
    .eq("amount_cents", 11000)
    .eq("occurred_on", "2026-12-18")
    .ilike("description", "Jean%");
  expect(error, "admin jean 110").toBeNull();
  return (data ?? []) as { id: string; occurred_on: string }[];
}

async function billRow(admin: Admin) {
  const { data, error } = await admin
    .from("bills")
    .select("id, status, paid_transaction_id, description, amount_min_cents, due_on")
    .eq("id", GALINHAS_BILL_ID)
    .single();
  expect(error, "admin bill galinhas-jean").toBeNull();
  return data as {
    id: string;
    status: string;
    paid_transaction_id: string | null;
    description: string;
    amount_min_cents: number | string;
    due_on: string | null;
  };
}

async function countBills(admin: Admin): Promise<number> {
  // Only the 41 golden bills count. Another ref's concurrent Playwright run
  // (see the e2e concurrency queue in ci.yml) can seed/settle `e2e-*`
  // fixtures in the shared Supabase in the middle of this spec; those are
  // not part of the golden baseline this assertion protects.
  const { count, error } = await admin
    .from("bills")
    .select("*", { count: "exact", head: true })
    .not("id", "like", "e2e-%");
  expect(error, "admin count bills").toBeNull();
  return count ?? 0;
}

async function batchIds(admin: Admin): Promise<Set<string>> {
  const { data, error } = await admin.from("import_batches").select("id");
  expect(error, "admin batch ids").toBeNull();
  return new Set(((data ?? []) as { id: string }[]).map((row) => row.id));
}

test.describe("Importar `/importar` (TASK-6.3)", () => {
  test("reimporta Caixa/Alelo com 0 inseridos, relatório e concilia as galinhas (110) como pagas", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(150_000);
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Estado inicial: bill das galinhas já conciliada com a saída de R$ 110,00
    // em 18/12 (Jean Carlos Bandeira Brito, categoria animais_galinheiro).
    const originalBill = await billRow(admin);
    expect(originalBill.status, "galinhas paga antes do teste").toBe("pago");
    expect(originalBill.paid_transaction_id, "galinhas vinculada").toBeTruthy();
    const linkedTransactionId = originalBill.paid_transaction_id;
    if (!linkedTransactionId) throw new Error("missing paid_transaction_id");
    expect(Number(originalBill.amount_min_cents)).toBe(11000);

    const initialTxCount = await countTransactions(admin);
    const initialJean = await jean110Transactions(admin);
    expect(initialJean, "uma única saída de 110 para as galinhas").toHaveLength(1);
    expect(initialJean[0]?.id).toBe(linkedTransactionId);

    expect(await countBills(admin)).toBe(TOTAL_BILLS);

    const batchesBefore = await batchIds(admin);

    const restore = async () => {
      await admin
        .from("bills")
        .update({
          status: originalBill.status,
          paid_transaction_id: originalBill.paid_transaction_id,
        })
        .eq("id", GALINHAS_BILL_ID);
      const current = await batchIds(admin);
      const created = [...current].filter((id) => !batchesBefore.has(id));
      if (created.length > 0) {
        await admin.from("import_batches").delete().in("id", created);
      }
    };

    try {
      // Reabre a bill para provar que a conciliação §3.14 acontece de novo no
      // reimport (o relatório mostra "paga · saída <tx>" e o banco volta a
      // vinculá-la à mesma saída, sem criar transação nova).
      const reset = await admin
        .from("bills")
        .update({ status: "aberto", paid_transaction_id: null })
        .eq("id", GALINHAS_BILL_ID);
      expect(reset.error, "reset galinhas para aberto").toBeNull();

      await loginAsOwner(page, baseURL ?? "http://localhost:3000", admin, env.email);

      await expect(
        page.getByRole("heading", { name: "Importar extratos", level: 1 }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("heading", { name: "Últimos lotes" })).toBeVisible();

      // ---------------------------------------------------- Caixa: pré-visualização
      await page
        .locator("#import-arquivo")
        .setInputFiles(resolve(FIXTURES, "extrato-2026-12.csv"));
      await page.getByRole("button", { name: "Analisar prévia" }).click();

      const previewSection = page.locator('section[aria-labelledby="previa-heading"]');
      await expect(previewSection).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("#previa-heading")).toHaveText("extrato-2026-12.csv");
      await expect(
        previewSection.getByText("Caixa · 70 linhas · 0 novas · 70 duplicadas"),
      ).toBeVisible();
      await expect(
        previewSection.getByText("Todas as linhas já estão no banco."),
      ).toBeVisible();
      await expect(
        previewSection.getByRole("button", { name: "Registrar lote (0 novas)" }),
      ).toBeVisible();

      // Prévia não grava nada: nem transação, nem conciliação da bill.
      expect(await countTransactions(admin)).toBe(initialTxCount);
      expect((await billRow(admin)).status).toBe("aberto");

      // ------------------------------------------------------ Caixa: confirmar lote
      await previewSection
        .getByRole("button", { name: "Registrar lote (0 novas)" })
        .click();

      const report = page.locator('section[aria-labelledby="relatorio-heading"]');
      await expect(report).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("#relatorio-heading")).toHaveText("extrato-2026-12.csv");

      const reportStats = report.locator("dl").first().locator("dd");
      await expect(reportStats.nth(0)).toHaveText("70");
      await expect(reportStats.nth(1)).toHaveText("0");
      await expect(reportStats.nth(2)).toHaveText("70");
      await expect(reportStats.nth(3)).toHaveText("0");

      await expect(
        report.getByText(
          "Reimportação idempotente: 0 inseridas, 70 duplicadas — nada foi duplicado no banco.",
        ),
      ).toBeVisible();

      // Conciliação §3.14 visível no relatório: bill das galinhas paga pela
      // saída já existente (nunca gera segunda saída).
      await expect(report.getByText("conciliação de contas (§3.14)")).toBeVisible();
      const reconciledRow = report
        .locator("li")
        .filter({ hasText: "3 galinhas + 1 galo (restante)" });
      await expect(reconciledRow).toHaveCount(1);
      await expect(reconciledRow).toContainText(
        `paga · saída ${linkedTransactionId.slice(0, 8)}`,
      );
      await expect(report).not.toContainText("Conciliação ambígua");

      // Banco: 0 inseridas, 1 única saída de 110 (a original), bill paga e vinculada.
      expect(await countTransactions(admin)).toBe(initialTxCount);
      const billAfter = await billRow(admin);
      expect(billAfter.status).toBe("pago");
      expect(billAfter.paid_transaction_id).toBe(linkedTransactionId);
      expect(await jean110Transactions(admin)).toHaveLength(1);
      expect(await countBills(admin)).toBe(TOTAL_BILLS);

      const { data: caixaBatch, error: caixaBatchError } = await admin
        .from("import_batches")
        .select("kind, filename, lines, imported, duplicates, errors")
        .eq("kind", "caixa")
        .eq("filename", "extrato-2026-12.csv")
        .order("created_at", { ascending: false })
        .limit(1)
        .single();
      expect(caixaBatchError).toBeNull();
      expect(caixaBatch).toMatchObject({
        kind: "caixa",
        filename: "extrato-2026-12.csv",
        lines: 70,
        imported: 0,
        duplicates: 70,
        errors: [],
      });

      mkdirSync(dirname(SCREENSHOT), { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: SCREENSHOT, fullPage: true });

      // Previsão: bill das galinhas conciliada não entra no total (golden 7.915,49).
      await page.goto("/previsao");
      await expect(page.getByRole("heading", { name: "Previsão até 31/12" })).toBeVisible(
        { timeout: 30_000 },
      );
      const totalCard = page.locator(".card-metric").filter({ hasText: "total 31/12" });
      await expect(totalCard).toHaveCount(1);
      await expect(totalCard).toContainText("R$ 7.915,49");
      const cashCard = page.locator(".card-metric").filter({ hasText: "dinheiro 31/12" });
      await expect(cashCard).toHaveCount(1);
      await expect(cashCard).toContainText("R$ 3.915,49");

      // -------------------------------------------------------- Alelo: reimportação
      await page.goto("/importar");
      await expect(
        page.getByRole("heading", { name: "Importar extratos", level: 1 }),
      ).toBeVisible({ timeout: 30_000 });
      await page
        .locator("#import-arquivo")
        .setInputFiles(resolve(FIXTURES, "extrato-2026-alelo.csv"));
      await page.getByRole("button", { name: "Analisar prévia" }).click();

      const aleloPreview = page.locator('section[aria-labelledby="previa-heading"]');
      await expect(aleloPreview).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("#previa-heading")).toHaveText("extrato-2026-alelo.csv");
      await expect(
        aleloPreview.getByText("Alelo · 66 linhas · 0 novas · 66 duplicadas"),
      ).toBeVisible();
      await aleloPreview
        .getByRole("button", { name: "Registrar lote (0 novas)" })
        .click();

      const aleloReport = page.locator('section[aria-labelledby="relatorio-heading"]');
      await expect(aleloReport).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("#relatorio-heading")).toHaveText(
        "extrato-2026-alelo.csv",
      );
      const aleloStats = aleloReport.locator("dl").first().locator("dd");
      await expect(aleloStats.nth(0)).toHaveText("66");
      await expect(aleloStats.nth(1)).toHaveText("0");
      await expect(aleloStats.nth(2)).toHaveText("66");
      await expect(aleloStats.nth(3)).toHaveText("0");
      await expect(
        aleloReport.getByText(
          "Reimportação idempotente: 0 inseridas, 66 duplicadas — nada foi duplicado no banco.",
        ),
      ).toBeVisible();
      await expect(
        aleloReport.getByText(
          "Nenhuma conta em aberto precisou ser conciliada neste lote.",
        ),
      ).toBeVisible();

      expect(await countTransactions(admin)).toBe(initialTxCount);
      const { data: aleloBatch, error: aleloBatchError } = await admin
        .from("import_batches")
        .select("kind, filename, lines, imported, duplicates, errors")
        .eq("kind", "alelo")
        .eq("filename", "extrato-2026-alelo.csv")
        .order("created_at", { ascending: false })
        .limit(1)
        .single();
      expect(aleloBatchError).toBeNull();
      expect(aleloBatch).toMatchObject({
        kind: "alelo",
        filename: "extrato-2026-alelo.csv",
        lines: 66,
        imported: 0,
        duplicates: 66,
        errors: [],
      });
    } finally {
      await restore();
    }

    // Estado restaurado: 41 bills, galinhas paga vinculada à mesma saída, sem
    // transações novas nem lotes de teste.
    const finalBill = await billRow(admin);
    expect(finalBill.status).toBe(originalBill.status);
    expect(finalBill.paid_transaction_id).toBe(originalBill.paid_transaction_id);
    expect(await countTransactions(admin)).toBe(initialTxCount);
    expect(await jean110Transactions(admin)).toHaveLength(1);
    expect(await batchIds(admin)).toEqual(batchesBefore);
  });
});
