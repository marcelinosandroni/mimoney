import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * E2E dos badges de estorno e transferência em `/lancamentos` (TASK-2.6).
 *
 * Cria uma compra (out 77,00) e um estorno (in 77,00) no banco com o
 * service_role e exercita o fluxo real na UI, sempre logado como owner (RLS):
 *
 *   1. estorno sem `refund_of_id` -> badge "estorno sem par"; a compra ainda
 *      conta como saída (KPI "saiu" sobe 77,00 e "sobrou" cai 77,00).
 *   2. pareamento (`refund_of_id = compra`) -> badge "estorno (pareado)" +
 *      referência "compra: ..." no estorno; badge "anulada" + "estorno de ..."
 *      + "líquido R$ 0,00" na compra; os quatro KPIs voltam aos golden numbers.
 *   3. transferência interna via `create_transfer` -> as DUAS pernas exibem
 *      badge "transferência" + "fora dos KPIs" + referência "par: ..." e os
 *      KPIs permanecem nos golden numbers (perna de transferência é neutra).
 *
 * A limpeza via service_role (delete_transfer + delete das transações do
 * teste) roda no finally e garante que o ledger volte aos números golden.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const GOLDEN = {
  available: "R$ 1.892,56",
  entries: "R$ 10.247,00",
  exits: "R$ 8.129,49",
  net: "R$ 2.117,51",
} as const;

/** Golden + a compra de 77,00 ainda NÃO anulada (estorno pendente). */
const UNPAIRED = {
  available: "R$ 1.892,56",
  entries: "R$ 10.247,00",
  exits: "R$ 8.206,49",
  net: "R$ 2.040,51",
} as const;

const DAY = "2026-12-18";
const AMOUNT_CENTS = 7700;
const TRANSFER_CENTS = 5555;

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
    options: { redirectTo: `${baseURL}/auth/callback?next=%2Flancamentos` },
  });
  expect(error, "admin.generateLink").toBeNull();
  const tokenHash = data?.properties?.hashed_token;
  expect(tokenHash, "hashed_token").toBeTruthy();
  if (!tokenHash) throw new Error("missing hashed_token");

  await page.goto(
    `/auth/callback?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=%2Flancamentos`,
  );
  await expect(page).toHaveURL(/\/lancamentos/);
}

async function expectKpi(page: Page, label: string, value: string) {
  const card = page.locator(".card-metric").filter({ hasText: label });
  await expect(card, `KPI ${label}`).toHaveCount(1);
  await expect(card, `KPI ${label}`).toContainText(value);
}

async function expectKpis(
  page: Page,
  expected: typeof GOLDEN | typeof UNPAIRED,
  label: string,
) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Seu realizado em números" }),
  ).toBeVisible();
  await expectKpi(page, "disponível", expected.available);
  await expectKpi(page, "entrou", expected.entries);
  await expectKpi(page, "saiu", expected.exits);
  await expectKpi(page, "sobrou", expected.net);
  test.info().annotations.push({ type: "kpis", description: label });
}

test.describe("Estorno pareado e transferência na UI (TASK-2.6)", () => {
  test("pareia estorno com a compra e pernas de transferência não alteram KPIs", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const env = loadEnv();
    test.skip(!env, "Needs .env.local with Supabase service_role + ALLOWED_EMAIL");
    if (!env || !baseURL) return;

    const admin = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const marker = `E2E 2.6 ${Date.now()}`;
    const purchaseDesc = `${marker} compra`;
    const refundDesc = `${marker} estorno`;
    const transferNote = `${marker} transfer`;

    let transferId: string | null = null;
    const cleanup = async () => {
      if (transferId) {
        const { error } = await admin.rpc("delete_transfer", {
          p_transfer_id: transferId,
        });
        expect(error, "delete_transfer").toBeNull();
        transferId = null;
      }
      const { error } = await admin
        .from("transactions")
        .delete()
        .or(`description.eq.${purchaseDesc},description.eq.${refundDesc}`);
      expect(error, "cleanup transactions").toBeNull();
    };
    await cleanup();

    // Fixture ids: C6 (compra + estorno) e Caixa (destino da transferência).
    const { data: accounts, error: accountsError } = await admin
      .from("accounts")
      .select("id, name, owner_id")
      .in("name", ["C6", "Caixa"]);
    expect(accountsError, "accounts").toBeNull();
    const c6 = accounts?.find((row) => row.name === "C6");
    const caixa = accounts?.find((row) => row.name === "Caixa");
    expect(c6, "account C6").toBeTruthy();
    expect(caixa, "account Caixa").toBeTruthy();
    if (!c6 || !caixa) return;

    const { data: categories, error: categoriesError } = await admin
      .from("categories")
      .select("id, direction")
      .eq("name", "comida");
    expect(categoriesError, "category comida").toBeNull();
    const category = categories?.find((row) => row.direction === "out");
    expect(category, "category comida out").toBeTruthy();
    if (!category) return;

    const ownerId = c6.owner_id as string;

    // ------------------------------------------------ compra + estorno (sem par)
    const { data: purchase, error: purchaseError } = await admin
      .from("transactions")
      .insert({
        owner_id: ownerId,
        occurred_on: DAY,
        account_id: c6.id,
        category_id: category.id,
        direction: "out",
        amount_cents: AMOUNT_CENTS,
        description: purchaseDesc,
        detail: "e2e 2.6 compra",
        source: "manual",
      })
      .select("id")
      .single();
    expect(purchaseError, "insert purchase").toBeNull();

    const { data: refund, error: refundError } = await admin
      .from("transactions")
      .insert({
        owner_id: ownerId,
        occurred_on: DAY,
        account_id: c6.id,
        direction: "in",
        amount_cents: AMOUNT_CENTS,
        description: refundDesc,
        detail: "e2e 2.6 estorno",
        source: "manual",
        is_refund: true,
      })
      .select("id")
      .single();
    expect(refundError, "insert refund").toBeNull();
    expect(purchase?.id, "purchase id").toBeTruthy();
    expect(refund?.id, "refund id").toBeTruthy();
    if (!purchase || !refund) return;

    try {
      await loginAsOwner(page, baseURL, admin, env.email);

      // ------------------------------------------ 1. estorno ainda sem par
      await page.goto(`/lancamentos?from=${DAY}&to=${DAY}`);

      const refundRow = page.locator(`tbody tr[data-row-id="${refund.id}"]`);
      const purchaseRow = page.locator(`tbody tr[data-row-id="${purchase.id}"]`);
      await expect(refundRow).toHaveCount(1);
      await expect(purchaseRow).toHaveCount(1);

      await expect(refundRow).toContainText("estorno sem par");
      await expect(refundRow).not.toContainText("estorno (pareado)");
      await expect(purchaseRow).not.toContainText("anulada");
      await expect(purchaseRow).not.toContainText("estorno de");
      await expect(purchaseRow).toContainText("- R$ 77,00");

      await expectKpis(page, UNPAIRED, "com estorno sem par: compra ainda é saída");

      // ------------------------------------------ 2. pareia o estorno
      const { error: pairError } = await admin
        .from("transactions")
        .update({ refund_of_id: purchase.id })
        .eq("id", refund.id);
      expect(pairError, "pair refund").toBeNull();

      await page.goto(`/lancamentos?from=${DAY}&to=${DAY}`);

      await expect(refundRow).toContainText("estorno (pareado)");
      await expect(refundRow).not.toContainText("estorno sem par");
      await expect(refundRow).toContainText(`compra: ${purchaseDesc}`);

      await expect(purchaseRow).toHaveAttribute("data-annulled", "true");
      await expect(purchaseRow).toContainText("anulada");
      await expect(purchaseRow).toContainText(`estorno de ${refundDesc}`);
      await expect(purchaseRow).toContainText("líquido R$ 0,00");

      // KPIs batem: a compra anulada sai das saídas, o estorno nunca foi
      // entrada; sobrou e disponível voltam aos golden numbers.
      await expectKpis(page, GOLDEN, "estorno pareado: KPIs golden");

      // ------------------------------------------ 3. transferência interna
      const { data: transfer, error: transferError } = await admin.rpc(
        "create_transfer",
        {
          p_from_account_id: c6.id,
          p_to_account_id: caixa.id,
          p_amount_cents: TRANSFER_CENTS,
          p_kind: "internal",
          p_occurred_on: DAY,
          p_note: transferNote,
          p_owner_id: ownerId,
        },
      );
      expect(transferError, "create_transfer").toBeNull();
      const created = Array.isArray(transfer) ? transfer[0] : transfer;
      transferId = (created?.id ?? null) as string | null;
      expect(transferId, "transfer id").toBeTruthy();

      await expectKpis(page, GOLDEN, "transferência criada: KPIs inalterados");

      await page.goto(`/lancamentos?from=${DAY}&to=${DAY}`);
      const transferLegs = page
        .locator('tbody tr[data-transfer="true"]')
        .filter({ hasText: transferNote });
      await expect(transferLegs, "duas pernas da transferência").toHaveCount(2);
      for (const leg of await transferLegs.all()) {
        await expect(leg).toContainText("transferência");
        await expect(leg).toContainText("fora dos KPIs");
        await expect(leg).toContainText("par: Transfer: internal");
      }
      // Uma perna é saída, a outra é entrada.
      const legDirections = await transferLegs
        .locator("td")
        .filter({ hasText: /^(Entrada|Saída)$/ })
        .allTextContents();
      expect(legDirections.sort()).toEqual(["Entrada", "Saída"]);

      // Remover a transferência do teste também não mexe nos KPIs.
      const { error: deleteTransferError } = await admin.rpc("delete_transfer", {
        p_transfer_id: transferId,
      });
      expect(deleteTransferError, "delete_transfer").toBeNull();
      transferId = null;
      await expectKpis(page, GOLDEN, "transferência removida: KPIs inalterados");

      // Par golden (CDB aplicar 16/12 / resgatar 18/12): 4 pernas, todas com
      // badge. As duas pernas do resgate compartilham a descrição
      // "Transfer: cdb_redeem" (saída do CDB, entrada no Caixa).
      await page.goto("/lancamentos?from=2026-12-16&to=2026-12-18");
      const goldenLegs = page.locator('tbody tr[data-transfer="true"]');
      await expect(goldenLegs, "4 pernas golden de transferência").toHaveCount(4);
      for (const leg of await goldenLegs.all()) {
        await expect(leg).toContainText("transferência");
        await expect(leg).toContainText("fora dos KPIs");
      }
      const redeemLegs = page
        .locator('tbody tr[data-transfer="true"]')
        .filter({ has: page.locator("td p", { hasText: /^Transfer: cdb_redeem$/ }) });
      await expect(redeemLegs, "duas pernas do resgate do CDB").toHaveCount(2);
      await expect(redeemLegs.first()).toContainText("par: Transfer: cdb_redeem");

      // ------------------------------------------ 4. limpeza -> golden
      await cleanup();
      await expectKpis(page, GOLDEN, "após limpeza: golden restaurado");

      await page.goto(`/lancamentos?from=${DAY}&to=${DAY}`);
      await expect(page.locator("tbody tr").filter({ hasText: marker })).toHaveCount(0);
    } finally {
      await cleanup();
    }
  });
});
