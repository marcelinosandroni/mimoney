import { describe, expect, it } from "vitest";
import {
  centsToInput,
  formatCents,
  formatDate,
  formatDateShort,
  formatSignedCents,
  parseBrlToCents,
  todayIsoDate,
} from "@/app/lancamentos/_lib/format";
import {
  buildLancamentosHref,
  FLASH_MESSAGES,
  parseLancamentosSearchParams,
  parseTransactionForm,
} from "@/app/lancamentos/_lib/schema";

const ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CATEGORY_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TX_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function formData(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    data.set(key, value);
  }
  return data;
}

function validForm(overrides: Record<string, string> = {}): FormData {
  return formData({
    occurredOn: "2026-12-18",
    accountId: ACCOUNT_ID,
    direction: "out",
    amount: "1.234,56",
    categoryId: CATEGORY_ID,
    description: "  Supermercado  ",
    detail: "  compra da semana  ",
    ...overrides,
  });
}

describe("format (lançamentos)", () => {
  it("formats integer cents as pt-BR BRL", () => {
    expect(formatCents(123456)).toBe("R$ 1.234,56");
    expect(formatCents(0)).toBe("R$ 0,00");
    expect(formatCents(5)).toBe("R$ 0,05");
    expect(formatCents(1024700)).toBe("R$ 10.247,00");
  });

  it("rejects non-integer cents", () => {
    expect(() => formatCents(12.34)).toThrow(RangeError);
    expect(() => centsToInput(Number.NaN)).toThrow(RangeError);
  });

  it("signs values by direction", () => {
    expect(formatSignedCents("out", 11000)).toBe("- R$ 110,00");
    expect(formatSignedCents("in", 1024700)).toBe("+ R$ 10.247,00");
  });

  it("formats ISO dates without timezone drift", () => {
    expect(formatDate("2026-12-18")).toBe("18/12/2026");
    expect(formatDate("2026-01-05")).toBe("05/01/2026");
    expect(formatDateShort("2026-12-18")).toBe("18/12");
    expect(formatDate("not-a-date")).toBe("not-a-date");
  });

  it("computes today in America/Sao_Paulo", () => {
    expect(todayIsoDate(new Date("2026-12-18T02:30:00Z"))).toBe("2026-12-17");
    expect(todayIsoDate(new Date("2026-12-18T12:00:00Z"))).toBe("2026-12-18");
  });

  it("converts cents back to an editable input value", () => {
    expect(centsToInput(123456)).toBe("1234,56");
    expect(centsToInput(5)).toBe("0,05");
    expect(centsToInput(11000)).toBe("110,00");
  });

  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1.234.567,89", 123456789],
    ["1234.56", 123456],
    ["1.234", 123400],
    ["10.50", 1050],
    ["1234", 123400],
    ["R$ 12,50", 1250],
    ["R$12,5", 1250],
    ["0,01", 1],
  ])("parses %s → %i cents", (input, cents) => {
    expect(parseBrlToCents(input)).toBe(cents);
  });

  it.each([
    "",
    "   ",
    "abc",
    "0,00",
    "-5,00",
    "1.234,567",
    "1,234.56",
    "12,3,4",
    "1.23.4",
    "R$",
    "12 34",
  ])("rejects invalid money input %j", (input) => {
    expect(parseBrlToCents(input)).toBeNull();
  });
});

describe("parseLancamentosSearchParams", () => {
  it("uses safe defaults for empty params", () => {
    expect(parseLancamentosSearchParams({})).toEqual({ page: 1, limit: 25 });
  });

  it("accepts valid filters", () => {
    expect(
      parseLancamentosSearchParams({
        from: "2026-12-01",
        to: "2026-12-18",
        accountId: ACCOUNT_ID,
        categoryId: CATEGORY_ID,
        direction: "in",
        page: "3",
        limit: "50",
        editar: TX_ID,
        ok: "criado",
      }),
    ).toEqual({
      from: "2026-12-01",
      to: "2026-12-18",
      accountId: ACCOUNT_ID,
      categoryId: CATEGORY_ID,
      direction: "in",
      page: 3,
      limit: 50,
      editId: TX_ID,
      ok: "criado",
    });
  });

  it("drops invalid values instead of forwarding them to Postgres", () => {
    expect(
      parseLancamentosSearchParams({
        from: "18/12/2026",
        to: "2026-13-99",
        accountId: "not-a-uuid",
        categoryId: "123",
        direction: "sideways",
        page: "-2",
        limit: "30",
        editar: "drop table",
        ok: "hacked",
      }),
    ).toEqual({ page: 1, limit: 25 });
  });

  it("clamps the page and picks the first value of repeated params", () => {
    expect(parseLancamentosSearchParams({ page: "0" }).page).toBe(1);
    expect(parseLancamentosSearchParams({ page: "9999999" }).page).toBe(100_000);
    expect(parseLancamentosSearchParams({ direction: ["out", "in"] }).direction).toBe(
      "out",
    );
    expect(parseLancamentosSearchParams({ limit: "100" }).limit).toBe(100);
  });

  it("exposes every flash message declared in FLASH_MESSAGES", () => {
    for (const kind of Object.keys(FLASH_MESSAGES)) {
      expect(parseLancamentosSearchParams({ ok: kind }).ok).toBe(kind);
    }
  });
});

describe("buildLancamentosHref", () => {
  const base = { page: 1, limit: 25 as const };

  it("builds a bare path with defaults", () => {
    expect(buildLancamentosHref(base)).toBe("/lancamentos");
  });

  it("preserves filters and omits defaults", () => {
    const filters = {
      from: "2026-12-01",
      to: "2026-12-18",
      accountId: ACCOUNT_ID,
      categoryId: CATEGORY_ID,
      direction: "out" as const,
      page: 2,
      limit: 50 as const,
      editId: TX_ID,
      ok: "editado" as const,
    };
    const href = buildLancamentosHref(filters);
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/lancamentos");
    expect(url.searchParams.get("from")).toBe("2026-12-01");
    expect(url.searchParams.get("to")).toBe("2026-12-18");
    expect(url.searchParams.get("accountId")).toBe(ACCOUNT_ID);
    expect(url.searchParams.get("categoryId")).toBe(CATEGORY_ID);
    expect(url.searchParams.get("direction")).toBe("out");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("limit")).toBe("50");
    expect(url.searchParams.get("editar")).toBe(TX_ID);
    expect(url.searchParams.get("ok")).toBe("editado");

    expect(
      new URL(buildLancamentosHref({ ...base, page: 1, limit: 25 }), "http://x").search,
    ).toBe("");
    expect(
      new URL(
        buildLancamentosHref({ ...filters, limit: 25 }),
        "http://x",
      ).searchParams.has("limit"),
    ).toBe(false);
  });

  it("applies overrides and can clear edit/flash", () => {
    const href = buildLancamentosHref(
      { ...base, page: 3, editId: TX_ID, ok: "criado" },
      { page: 1, editId: undefined, ok: undefined },
    );
    expect(href).toBe("/lancamentos");
  });
});

describe("parseTransactionForm", () => {
  it("maps a valid create form to TransactionInput with integer cents", () => {
    const result = parseTransactionForm(validForm());
    expect(result.success).toBe(true);
    if (!result.success) return;

    expect(result.data).toMatchObject({
      occurredOn: "2026-12-18",
      accountId: ACCOUNT_ID,
      direction: "out",
      amountCents: 123456,
      categoryId: CATEGORY_ID,
      description: "Supermercado",
      detail: "compra da semana",
      source: "manual",
      isRefund: false,
      refundOfId: null,
      transferId: null,
    });
    expect(Number.isInteger(result.data.amountCents)).toBe(true);
  });

  it("normalizes empty category/detail to null and accepts comma decimals", () => {
    const result = parseTransactionForm(
      validForm({ amount: "12,5", categoryId: "", detail: "   ", direction: "in" }),
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.amountCents).toBe(1250);
    expect(result.data.categoryId).toBeNull();
    expect(result.data.detail).toBeNull();
    expect(result.data.direction).toBe("in");
  });

  it("rejects an invalid amount", () => {
    const result = parseTransactionForm(validForm({ amount: "abc" }));
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.fieldErrors.amount).toMatch(/Valor inválido/);
    expect(result.message).toBe("Revise os campos destacados.");
  });

  it("rejects zero amounts", () => {
    const result = parseTransactionForm(validForm({ amount: "0,00" }));
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.fieldErrors.amount).toBeDefined();
  });

  it("reports field errors for missing account, blank description and bad direction", () => {
    const result = parseTransactionForm(
      validForm({ accountId: "", description: "   ", direction: "sideways" }),
    );
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.fieldErrors.accountId).toBe("Selecione uma conta.");
    expect(result.fieldErrors.description).toBe("Informe uma descrição.");
    expect(result.fieldErrors.direction).toBe("Selecione entrada ou saída.");
  });

  it("rejects an invalid date", () => {
    const result = parseTransactionForm(validForm({ occurredOn: "18/12/2026" }));
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.fieldErrors.occurredOn).toBe("Informe uma data válida.");
  });

  it("preserves refund flags from the existing row and forces direction=in", () => {
    const out = parseTransactionForm(validForm({ direction: "out" }), {
      isRefund: true,
      refundOfId: TX_ID,
    });
    expect(out.success).toBe(false);
    if (out.success) return;
    expect(out.fieldErrors.direction).toMatch(/Estorno/);

    const inbound = parseTransactionForm(validForm({ direction: "in" }), {
      isRefund: true,
      refundOfId: TX_ID,
    });
    expect(inbound.success).toBe(true);
    if (!inbound.success) return;
    expect(inbound.data.isRefund).toBe(true);
    expect(inbound.data.refundOfId).toBe(TX_ID);
  });

  it("preserves source and transfer id from the row, never from the form", () => {
    const result = parseTransactionForm(
      formData({
        ...Object.fromEntries(validForm().entries()),
        source: "manual",
        transferId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        isRefund: "true",
      }),
      {
        source: "csv_import",
        isRefund: false,
        refundOfId: null,
        transferId: null,
      },
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.source).toBe("csv_import");
    expect(result.data.isRefund).toBe(false);
    expect(result.data.transferId).toBeNull();
  });
});
