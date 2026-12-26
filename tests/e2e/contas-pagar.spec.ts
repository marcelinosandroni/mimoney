import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E do pagar/receber do `/contas` (TASK-6.2).
 *
 * Bloco autenticado com o mesmo login real do dashboard: magic link via
 * service_role trocado em `/auth/callback`. Critério da task: marcar uma conta
 * como paga gera UMA transação vinculada (`bill:<id>:<YYYY-MM>`), atualiza o
 * status e, para conta `monthly`, cria o vencimento do mês seguinte.
 *
 * Fixtures próprias (`e2e-*`, vencimento em 2027-01, fora da previsão até
 * 31/12) são inseridas via service_role e removidas no `finally` — os 41
 * títulos e os golden numbers do banco ficam intactos ao final.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCREENSHOT = resolve(ROOT, "docs/screenshots/contas-pagar.png");

const PAY_ID = "e2e-pagar-mensal";
const PAY_DESC = "E2E Conta mensal (pagar)";
const PAY_TX_HASH = `bill:${PAY_ID}:2027-01`;
const PAY_NEXT_ID = "e2e-pagar-mensal-2027-02";

const RECEIVE_ID = "e2e-receber-mensal";
const RECEIVE_DESC = "E2E Recebível mensal (receber)";
const RECEIVE_TX_HASH = `bill:${RECEIVE_ID}:2027-01`;
const RECEIVE_NEXT_ID = "e2e-receber-mensal-2027-02";
const RECEIVE_AMOUNT_CENTS = 50_000;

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

function todaySaoPaulo(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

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

async function clearFixtures(admin: Admin) {
  // Unlink first: transactions cannot be deleted while a bill points at them.
  const unlink = await admin
    .from("bills")
    .update({ paid_transaction_id: null })
    .like("id", "e2e-%");
  if (unlink.error) throw unlink.error;
  const bills = await admin.from("bills").delete().like("id", "e2e-%");
  if (bills.error) throw bills.error;
  const txs = await admin
    .from("transactions")
    .delete()
    .like("external_hash", "bill:e2e-%");
  if (txs.error) throw txs.error;
}

/** Fresh client so cleanup still runs after a test timeout aborts the body. */
async function clearFixturesFromEnv() {
  const env = loadEnv();
  if (!env) return;
  const admin = createClient(env.url, env.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await clearFixtures(admin);
}

async function seedFixtures(admin: Admin) {
  await clearFixtures(admin);
  const ownerQuery = await admin
    .from("bills")
    .select("owner_id")
    .limit(1)
    .single<{ owner_id: string }>();
  expect(ownerQuery.error, "owner_id lookup").toBeNull();
  const ownerId = ownerQuery.data?.owner_id;
  expect(ownerId, "owner_id").toBeTruthy();

  const seeded = await admin.from("bills").insert([
    {
      id: PAY_ID,
      owner_id: ownerId,
      kind: "pagar",
      description: PAY_DESC,
      amount_min_cents: 12_345,
      amount_max_cents: 12_345,
      precision: "exact",
      due_on: "2027-01-31",
      status: "aberto",
      recurrence: "monthly",
      source: "e2e",
      note: "fixture e2e TASK-6.2 (removida no finally)",
      priority: 3,
    },
    {
      id: RECEIVE_ID,
      owner_id: ownerId,
      kind: "receber",
      description: RECEIVE_DESC,
      amount_min_cents: RECEIVE_AMOUNT_CENTS,
      amount_max_cents: RECEIVE_AMOUNT_CENTS,
      precision: "estimate",
      due_on: "2027-01-15",
      status: "aberto",
      recurrence: "monthly",
      source: "e2e",
      note: "fixture e2e TASK-6.2 (removida no finally)",
      priority: 3,
    },
  ]);
  expect(seeded.error, "seed e2e bills").toBeNull();
}

interface BillRow {
  id: string;
  kind: "pagar" | "receber";
  description: string;
  amount_min_cents: number;
  amount_max_cents: number;
  due_on: string | null;
  status: string;
  recurrence: string;
  priority: number;
  paid_transaction_id: string | null;
}

async function getBill(admin: Admin, id: string): Promise<BillRow | null> {
  const { data, error } = await admin
    .from("bills")
    .select(
      "id, kind, description, amount_min_cents, amount_max_cents, due_on, status, recurrence, priority, paid_transaction_id",
    )
    .eq("id", id)
    .maybeSingle<BillRow>();
  expect(error, `bill ${id}`).toBeNull();
  return data;
}

interface TxRow {
  id: string;
  occurred_on: string;
  account_id: string;
  direction: "in" | "out";
  amount_cents: number;
  category_id: string | null;
  description: string;
  detail: string | null;
  external_hash: string;
}

async function getTransactionsForHash(admin: Admin, hash: string): Promise<TxRow[]> {
  const { data, error } = await admin
    .from("transactions")
    .select(
      "id, occurred_on, account_id, direction, amount_cents, category_id, description, detail, external_hash",
    )
    .eq("external_hash", hash)
    .returns<TxRow[]>();
  expect(error, `transactions ${hash}`).toBeNull();
  return data ?? [];
}

async function countBillsLike(admin: Admin, pattern: string): Promise<number> {
  const { count, error } = await admin
    .from("bills")
    .select("id", { count: "exact", head: true })
    .like("id", pattern);
  expect(error, `count bills ${pattern}`).toBeNull();
  return count ?? 0;
}

async function openPayForm(page: Page, billId: string) {
  const details = page.locator(
    `section[data-status="aberto"] details[data-pay-bill="${billId}"]`,
  );
  await expect(details).toHaveCount(1);
  await details.locator("summary").click();
  const form = details.locator("form");
  await expect(form).toBeVisible();
  return form;
}

test.describe("Pagar/receber `/contas` (TASK-6.2)", () => {
  // Safety net: on timeout Playwright aborts the body without running its
  // `finally`; without this the `e2e-*` bills/transactions stay in the shared
  // database and break every later spec that asserts the golden numbers.
  test.afterEach(async () => {
    await clearFixturesFromEnv();
  });

  test.afterAll(async () => {
    await clearFixturesFromEnv();
  });

  test("pagar gera transação única + próximo vencimento; receber idem", async ({
    page,
    baseURL,
  }) => {
    // Pay + idempotent retry + receive against the live Supabase: 30s default
    // is not enough (chromium hit 30s and timed out).
    test.setTimeout(120_000);

    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const today = todaySaoPaulo();

    await seedFixtures(admin);
    const accountQuery = await admin
      .from("accounts")
      .select("id")
      .eq("name", "Caixa")
      .single<{ id: string }>();
    expect(accountQuery.error, "account Caixa").toBeNull();
    const caixaId = accountQuery.data?.id ?? "";

    try {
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

      // ---------------------------------------------------------------- pagar
      const payForm = await openPayForm(page, PAY_ID);
      await payForm.getByLabel("Conta").selectOption(caixaId);
      await payForm.getByLabel("Data").fill(today);
      await payForm.getByRole("button", { name: "Confirmar pagar" }).click();

      await expect(page).toHaveURL(new RegExp(`/contas\\?pago=${PAY_ID}`), {
        timeout: 30_000,
      });
      const payFlash = page.locator(`[data-pay-flash="${PAY_ID}"]`);
      await expect(payFlash).toBeVisible();
      await expect(payFlash).toContainText(
        `Pagar registrado: ${PAY_DESC} agora está pago.`,
      );
      const payNext = page.locator(`[data-pay-next="${PAY_NEXT_ID}"]`);
      await expect(payNext).toBeVisible();
      await expect(payNext).toContainText(PAY_NEXT_ID);
      await expect(payNext).toContainText("vence 28/02/2027");

      // Conta paga sai de "aberto" e aparece em "pago" com o vínculo.
      await expect(
        page.locator(
          'section[data-status="aberto"] details[data-pay-bill="e2e-pagar-mensal"]',
        ),
      ).toHaveCount(0);
      const paidRow = page
        .locator('section[data-status="pago"] ul > li')
        .filter({ hasText: PAY_DESC });
      await expect(paidRow).toHaveCount(1);
      await expect(paidRow).toContainText("pago · lançamento vinculado");

      // Próximo vencimento do mês seguinte (31/01 → 28/02) em "aberto".
      const nextRow = page
        .locator('section[data-status="aberto"] ul > li')
        .filter({ hasText: PAY_DESC });
      await expect(nextRow).toHaveCount(1);
      await expect(nextRow).toContainText("vence 28/02/2027");
      await expect(nextRow).toContainText("P3 · baixa");
      await expect(
        nextRow.locator(`details[data-pay-bill="${PAY_NEXT_ID}"]`),
      ).toHaveCount(1);
      await expect(
        nextRow.locator(`details[data-pay-bill="${PAY_NEXT_ID}"] summary`),
      ).toHaveText("Pagar");

      mkdirSync(dirname(SCREENSHOT), { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: SCREENSHOT, fullPage: true });

      // Transação única + vínculo + recorrência (service_role).
      const payTxs = await getTransactionsForHash(admin, PAY_TX_HASH);
      expect(payTxs).toHaveLength(1);
      const payTx = payTxs[0];
      expect(payTx).toMatchObject({
        direction: "out",
        amount_cents: 12_345,
        occurred_on: today,
        account_id: caixaId,
        category_id: null,
        description: PAY_DESC,
        detail: PAY_ID,
        external_hash: PAY_TX_HASH,
      });
      const paidBill = await getBill(admin, PAY_ID);
      expect(paidBill).toMatchObject({
        status: "pago",
        paid_transaction_id: payTx?.id,
        due_on: "2027-01-31",
        recurrence: "monthly",
      });
      const payNextBill = await getBill(admin, PAY_NEXT_ID);
      expect(payNextBill).toMatchObject({
        kind: "pagar",
        description: PAY_DESC,
        amount_min_cents: 12_345,
        amount_max_cents: 12_345,
        due_on: "2027-02-28",
        status: "aberto",
        recurrence: "monthly",
        priority: 3,
        paid_transaction_id: null,
      });
      expect(await countBillsLike(admin, "e2e-pagar-mensal%")).toBe(2);

      // Idempotência: retry do mesmo pagamento (bill reaberta contra a
      // transação já existente) reaproveita a transação pelo external_hash e
      // não duplica nem o lançamento nem o próximo vencimento.
      const reopen = await admin
        .from("bills")
        .update({ status: "aberto", paid_transaction_id: null })
        .eq("id", PAY_ID);
      expect(reopen.error, "reopen fixture bill").toBeNull();

      await page.goto("/contas");
      await expect(page.getByRole("heading", { name: "Contas e dívidas" })).toBeVisible({
        timeout: 30_000,
      });
      const retryForm = await openPayForm(page, PAY_ID);
      await retryForm.getByLabel("Conta").selectOption(caixaId);
      await retryForm.getByLabel("Data").fill(today);
      await retryForm.getByRole("button", { name: "Confirmar pagar" }).click();

      await expect(page).toHaveURL(new RegExp(`/contas\\?pago=${PAY_ID}`), {
        timeout: 30_000,
      });
      await expect(page.locator(`[data-pay-flash="${PAY_ID}"]`)).toContainText(
        "Transação criada e vinculada (sem duplicar em reenvio).",
      );
      const payTxsAfterRetry = await getTransactionsForHash(admin, PAY_TX_HASH);
      expect(payTxsAfterRetry).toHaveLength(1);
      expect(payTxsAfterRetry[0]?.id).toBe(payTx?.id);
      expect(await getBill(admin, PAY_ID)).toMatchObject({
        status: "pago",
        paid_transaction_id: payTx?.id,
      });
      expect(await countBillsLike(admin, "e2e-pagar-mensal%")).toBe(2);

      // -------------------------------------------------------------- receber
      await page.goto("/contas");
      await expect(page.getByRole("heading", { name: "Contas e dívidas" })).toBeVisible({
        timeout: 30_000,
      });
      const receiveForm = await openPayForm(page, RECEIVE_ID);
      await expect(
        page.locator(`details[data-pay-bill="${RECEIVE_ID}"][data-pay-kind="receber"]`),
      ).toHaveCount(1);
      await receiveForm.getByLabel("Conta").selectOption(caixaId);
      await receiveForm.getByLabel("Data").fill(today);
      await receiveForm.getByLabel("Valor (R$)").fill("500,00");
      await receiveForm.getByRole("button", { name: "Confirmar receber" }).click();

      await expect(page).toHaveURL(new RegExp(`/contas\\?pago=${RECEIVE_ID}`), {
        timeout: 30_000,
      });
      const receiveFlash = page.locator(`[data-pay-flash="${RECEIVE_ID}"]`);
      await expect(receiveFlash).toBeVisible();
      await expect(receiveFlash).toContainText(
        `Receber registrado: ${RECEIVE_DESC} agora está recebido.`,
      );
      const receiveNext = page.locator(`[data-pay-next="${RECEIVE_NEXT_ID}"]`);
      await expect(receiveNext).toContainText(RECEIVE_NEXT_ID);
      await expect(receiveNext).toContainText("vence 15/02/2027");

      const receivedRow = page
        .locator('section[data-status="recebido"] ul > li')
        .filter({ hasText: RECEIVE_DESC });
      await expect(receivedRow).toHaveCount(1);
      await expect(receivedRow).toContainText("recebido · lançamento vinculado");
      const receiveNextRow = page
        .locator('section[data-status="aberto"] ul > li')
        .filter({ hasText: RECEIVE_DESC });
      await expect(receiveNextRow).toHaveCount(1);
      await expect(receiveNextRow).toContainText("vence 15/02/2027");

      const receiveTxs = await getTransactionsForHash(admin, RECEIVE_TX_HASH);
      expect(receiveTxs).toHaveLength(1);
      const receiveTx = receiveTxs[0];
      expect(receiveTx).toMatchObject({
        direction: "in",
        amount_cents: RECEIVE_AMOUNT_CENTS,
        occurred_on: today,
        account_id: caixaId,
        category_id: null,
        description: RECEIVE_DESC,
        detail: RECEIVE_ID,
        external_hash: RECEIVE_TX_HASH,
      });
      expect(await getBill(admin, RECEIVE_ID)).toMatchObject({
        status: "recebido",
        paid_transaction_id: receiveTx?.id,
      });
      expect(await getBill(admin, RECEIVE_NEXT_ID)).toMatchObject({
        kind: "receber",
        description: RECEIVE_DESC,
        amount_min_cents: RECEIVE_AMOUNT_CENTS,
        amount_max_cents: RECEIVE_AMOUNT_CENTS,
        due_on: "2027-02-15",
        status: "aberto",
        recurrence: "monthly",
        paid_transaction_id: null,
      });
      expect(await countBillsLike(admin, "e2e-receber-mensal%")).toBe(2);
    } finally {
      await clearFixtures(admin);
    }

    // Banco volta aos 41 títulos e sem resíduo de transação/recorrência e2e.
    expect(await countBillsLike(admin, "%")).toBe(41);
    expect(await countBillsLike(admin, "e2e-%")).toBe(0);
    const residual = await admin
      .from("transactions")
      .select("id", { count: "exact", head: true })
      .like("external_hash", "bill:e2e-%");
    expect(residual.error).toBeNull();
    expect(residual.count ?? 0).toBe(0);
  });
});
