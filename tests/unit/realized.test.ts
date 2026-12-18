import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  computeRealized,
  isRealizedRefund,
  isRealizedTransferLeg,
  parseRealizedInput,
  type RealizedTransactionRow,
} from "@/lib/domain/realized";

// ----------------------------------------------------------- fixture loading

const FIXTURES = resolve(
  fileURLToPath(new URL("../fixtures/financeiro/", import.meta.url)),
);

/** Minimal RFC-4180 CSV parser (quoted fields, embedded commas/quotes/newlines). */
function parseCsv(raw: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i];
    if (quoted) {
      if (char === '"') {
        if (raw[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  if (!header) throw new Error("empty CSV");
  return body
    .filter((cells) => cells.some((cell) => cell.trim() !== ""))
    .map((cells) => {
      const record: Record<string, string> = {};
      header.forEach((name, index) => {
        record[name.trim()] = (cells[index] ?? "").trim();
      });
      return record;
    });
}

/** Exact BRL decimal string -> integer cents (no float round-trip). */
function parseBrlCents(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error(`invalid BRL amount: ${value}`);
  const reais = Number(match[1]);
  const cents = Number((match[2] ?? "").padEnd(2, "0"));
  return reais * 100 + cents;
}

function isRefundCsvRow(row: Record<string, string>): boolean {
  const detalhe = row.detalhe ?? "";
  const estabelecimento = row.estabelecimento ?? "";
  return (
    row.categoria === "estorno" ||
    /estorno/i.test(detalhe) ||
    estabelecimento.toLocaleLowerCase("pt-BR").startsWith("devolucao")
  );
}

/** Out-of-period rows (11/30–12/18 is the golden window) are kept for filter tests. */
const PERIOD_FROM = "2026-11-30";
const PERIOD_TO = "2026-12-18";

function fixtureRows(): RealizedTransactionRow[] {
  const sources: Array<{ name: string; file: string }> = [
    { name: "caixa", file: "extrato-2026-12.csv" },
    { name: "alelo", file: "extrato-2026-alelo.csv" },
  ];
  const rows: RealizedTransactionRow[] = [];
  for (const source of sources) {
    const records = parseCsv(readFileSync(resolve(FIXTURES, source.file), "utf8"));
    records.forEach((record, index) => {
      const data = record.data ?? "";
      rows.push({
        id: `${source.name}:${index}`,
        occurredOn: data,
        direction: record.tipo === "entrada" ? "in" : "out",
        amountCents: parseBrlCents(record.valor ?? ""),
        isRefund: isRefundCsvRow(record),
        refundOfId: null,
        // CDB apply is an internal transfer leg (aplicação 100% CDI, resgate em
        // 1 dia) — §3.2/§3.11: never counts in realized totals.
        transferId:
          record.categoria === "reserva_investimento"
            ? `transfer:cdb-apply:${data}`
            : null,
        categoria: record.categoria ?? "",
        estabelecimento: record.estabelecimento ?? "",
        detalhe: record.detalhe ?? "",
      });
    });
  }
  return rows;
}

/**
 * Attaches refund->purchase links the import pipeline (TASK-1.6) will produce.
 *
 * 1. Exact value match (same amount) pairs the 6 fully cancelled purchases:
 *    9,10 + 92,90 + 11,10 + 11,10 + 11,00 + 69,54 = 204,74.
 * 2. The two remaining matched refunds are partial refunds of a larger
 *    purchase in the period (rule §3.13 "compra integralmente anulada" only
 *    removes fully cancelled purchases):
 *      - 213,32 (15/12, "onibus Guanabara cancelado") -> 261,34 Smart Travel 15/12
 *      -  11,39 (16/12, "troco ... conta_secundaria") ->  30,00 conta_secundaria 14/12
 * 3. The 180,00 Beach Class refund has no purchase in the period -> stays
 *    unpaired (pending) and only leaves entries.
 */
function linkRefunds(rows: RealizedTransactionRow[]): void {
  const usedPurchases = new Set<string>();
  const purchases = rows.filter((row) => row.direction === "out" && !row.isRefund);

  for (const refund of rows.filter((row) => row.isRefund)) {
    const amount = refund.amountCents ?? 0;
    // 1) exact value match, preferring the same day when duplicates exist.
    const exact = purchases
      .filter((purchase) => !usedPurchases.has(purchase.id))
      .filter((purchase) => purchase.amountCents === amount)
      .sort((a, b) => {
        const aSame = a.occurredOn === refund.occurredOn ? 0 : 1;
        const bSame = b.occurredOn === refund.occurredOn ? 0 : 1;
        return aSame - bSame;
      })[0];
    if (exact) {
      refund.refundOfId = exact.id;
      usedPurchases.add(exact.id);
      continue;
    }
    // 2) known partial refunds (200,74 total paid on two larger purchases).
    const detail = String(refund.detalhe ?? "").toLowerCase();
    const partial = purchases
      .filter((purchase) => !usedPurchases.has(purchase.id))
      .filter((purchase) => (purchase.amountCents ?? 0) > amount)
      .filter((purchase) => {
        if (detail.includes("guanabara")) {
          return (
            purchase.categoria === "transporte" &&
            purchase.occurredOn === refund.occurredOn
          );
        }
        if (detail.includes("conta_secundaria")) {
          return purchase.categoria === "conta_secundaria";
        }
        return false;
      })[0];
    if (partial) {
      refund.refundOfId = partial.id;
      usedPurchases.add(partial.id);
    }
    // 3) otherwise leaves refundOfId null (pending, e.g. Beach Class 180,00).
  }
}

function fixtureTransactionRows(): RealizedTransactionRow[] {
  const rows = fixtureRows();
  linkRefunds(rows);
  return rows;
}

function row(
  overrides: Partial<RealizedTransactionRow> & { id: string },
): RealizedTransactionRow {
  return {
    occurredOn: "2026-12-10",
    direction: "out",
    amountCents: 1000,
    isRefund: false,
    refundOfId: null,
    transferId: null,
    ...overrides,
  };
}

// ----------------------------------------------------------------- golden

describe("computeRealized — golden numbers (30/11–18/12, plan §3)", () => {
  const rows = fixtureTransactionRows();
  const result = computeRealized({
    transactions: rows,
    from: PERIOD_FROM,
    to: PERIOD_TO,
  });

  it("entrou R$ 10.247,00 (estornos fora)", () => {
    expect(result.entriesCents).toBe(1_024_700);
  });

  it("saiu R$ 8.129,49 (6 compras anuladas + CDB 2.000 fora)", () => {
    expect(result.exitsCents).toBe(812_949);
  });

  it("sobrou R$ 2.117,51", () => {
    expect(result.netCents).toBe(211_751);
    expect(result.netCents).toBe(result.entriesCents - result.exitsCents);
  });

  it("110 lançamentos considerados = 126 − 9 estornos − 6 saídas anuladas − 1 CDB", () => {
    expect(result.grossCount).toBe(126);
    expect(result.consideredCount).toBe(110);
    expect(result.excluded.refundsCount).toBe(9);
    expect(result.excluded.annulledPurchasesCount).toBe(6);
    expect(result.excluded.transferLegsCount).toBe(1);
    expect(
      result.grossCount -
        result.excluded.refundsCount -
        result.excluded.annulledPurchasesCount -
        result.excluded.transferLegsCount,
    ).toBe(result.consideredCount);
    expect(result.consideredIds).toHaveLength(110);
  });

  it("refunds: 609,45 total; 429,45 paired; 180,00 pending (Beach Class)", () => {
    expect(result.excluded.refundsCents).toBe(60_945);
    expect(result.refunds.totalCents).toBe(60_945);
    expect(result.refunds.pairedCount).toBe(8);
    expect(result.refunds.pairedCents).toBe(42_945);
    expect(result.refunds.pendingCount).toBe(1);
    expect(result.refunds.pendingCents).toBe(18_000);
    expect(result.refunds.pendingIds).toHaveLength(1);
    const pending = rows.find((entry) => entry.id === result.refunds.pendingIds[0]);
    expect(pending?.amountCents).toBe(18_000);
    expect(String(pending?.detalhe ?? "")).toContain("Beach Class");
  });

  it("6 compras integralmente anuladas (20.474) e 2 compras com estorno parcial", () => {
    expect(result.excluded.annulledPurchasesCents).toBe(20_474);
    expect(result.annulledPurchaseIds).toHaveLength(6);
    expect(result.partialRefundPurchaseIds).toHaveLength(2);
    const partialAmounts = result.partialRefundPurchaseIds.map(
      (id) => rows.find((entry) => entry.id === id)?.amountCents,
    );
    expect(partialAmounts.sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([3000, 26_134]);
    // Partial purchases stay counted; refunds never appear as considered.
    for (const id of result.consideredIds) {
      const entry = rows.find((candidate) => candidate.id === id);
      expect(entry?.isRefund).toBe(false);
      expect(entry?.transferId ?? null).toBeNull();
    }
    // Every omitted row is a refund, an annulled purchase or a transfer leg.
    const accounted = new Set([
      ...result.consideredIds,
      ...result.annulledPurchaseIds,
      ...rows.filter((entry) => entry.isRefund).map((entry) => entry.id),
      ...rows.filter((entry) => entry.transferId != null).map((entry) => entry.id),
    ]);
    const inPeriod = rows.filter(
      (entry) =>
        (entry.occurredOn ?? "") >= PERIOD_FROM && (entry.occurredOn ?? "") <= PERIOD_TO,
    );
    expect(inPeriod.every((entry) => accounted.has(entry.id))).toBe(true);
  });
});

// --------------------------------------------------------------- unit rules

describe("computeRealized — rules", () => {
  const period = { from: "2026-12-01", to: "2026-12-31" };

  it("transfer legs (CDB, cash<->C6) never count in either side", () => {
    const result = computeRealized({
      from: period.from,
      to: period.to,
      transactions: [
        row({
          id: "cdb-apply",
          direction: "out",
          amountCents: 200_000,
          transferId: "t1",
        }),
        row({
          id: "cdb-redeem",
          direction: "in",
          amountCents: 200_000,
          transferId: "t1",
        }),
        row({ id: "c6-out", direction: "out", amountCents: 50_000, transferId: "t2" }),
        row({ id: "c6-in", direction: "in", amountCents: 50_000, transferId: "t2" }),
        row({ id: "income", direction: "in", amountCents: 30_000 }),
        row({ id: "lunch", direction: "out", amountCents: 4_000 }),
      ],
    });
    expect(result.entriesCents).toBe(30_000);
    expect(result.exitsCents).toBe(4_000);
    expect(result.netCents).toBe(26_000);
    expect(result.consideredCount).toBe(2);
    expect(result.excluded.transferLegsCount).toBe(4);
    expect(result.grossCount).toBe(6);
    expect(isRealizedTransferLeg({ transferId: "t1" })).toBe(true);
    expect(isRealizedTransferLeg({ transferId: null })).toBe(false);
  });

  it("unpaired refund leaves entries only and stays visible as pending", () => {
    const result = computeRealized({
      from: period.from,
      to: period.to,
      transactions: [
        row({ id: "income", direction: "in", amountCents: 50_000 }),
        row({ id: "lunch", direction: "out", amountCents: 10_000 }),
        row({
          id: "refund-beach",
          direction: "in",
          amountCents: 18_000,
          isRefund: true,
        }),
      ],
    });
    expect(result.entriesCents).toBe(50_000);
    expect(result.exitsCents).toBe(10_000);
    expect(result.netCents).toBe(40_000);
    expect(result.consideredCount).toBe(2);
    expect(result.excluded.refundsCount).toBe(1);
    expect(result.refunds.pendingIds).toEqual(["refund-beach"]);
    expect(result.refunds.pendingCents).toBe(18_000);
    expect(isRealizedRefund({ isRefund: true })).toBe(true);
  });

  it("full refund cancels the purchase: both legs leave exits and count", () => {
    const result = computeRealized({
      from: period.from,
      to: period.to,
      transactions: [
        row({ id: "income", direction: "in", amountCents: 50_000 }),
        row({ id: "purchase", direction: "out", amountCents: 11_000 }),
        row({
          id: "refund",
          direction: "in",
          amountCents: 11_000,
          isRefund: true,
          refundOfId: "purchase",
        }),
      ],
    });
    expect(result.entriesCents).toBe(50_000);
    expect(result.exitsCents).toBe(0);
    expect(result.consideredCount).toBe(1);
    expect(result.annulledPurchaseIds).toEqual(["purchase"]);
    expect(result.excluded.annulledPurchasesCount).toBe(1);
    expect(result.excluded.annulledPurchasesCents).toBe(11_000);
    expect(result.refunds.pairedCents).toBe(11_000);
  });

  it("partial refund keeps the purchase counted and nets its exit", () => {
    const result = computeRealized({
      from: period.from,
      to: period.to,
      transactions: [
        row({ id: "purchase", direction: "out", amountCents: 30_000 }),
        row({
          id: "refund-part",
          direction: "in",
          amountCents: 11_390,
          isRefund: true,
          refundOfId: "purchase",
        }),
      ],
    });
    expect(result.entriesCents).toBe(0);
    expect(result.exitsCents).toBe(18_610);
    expect(result.consideredCount).toBe(1);
    expect(result.consideredIds).toEqual(["purchase"]);
    expect(result.partialRefundPurchaseIds).toEqual(["purchase"]);
    expect(result.annulledPurchaseIds).toEqual([]);
    expect(result.refunds.pairedCount).toBe(1);
    expect(result.refunds.pairedCents).toBe(11_390);
  });

  it("multiple linked refunds summing to the purchase amount cancel it", () => {
    const result = computeRealized({
      from: period.from,
      to: period.to,
      transactions: [
        row({ id: "purchase", direction: "out", amountCents: 10_000 }),
        row({
          id: "r1",
          direction: "in",
          amountCents: 4_000,
          isRefund: true,
          refundOfId: "purchase",
        }),
        row({
          id: "r2",
          direction: "in",
          amountCents: 6_000,
          isRefund: true,
          refundOfId: "purchase",
        }),
      ],
    });
    expect(result.exitsCents).toBe(0);
    expect(result.consideredCount).toBe(0);
    expect(result.annulledPurchaseIds).toEqual(["purchase"]);
    expect(result.refunds.pairedCount).toBe(2);
    expect(result.refunds.pairedCents).toBe(10_000);
  });

  it("filters by inclusive period and keeps out-of-period rows out of gross", () => {
    const result = computeRealized({
      from: "2026-12-01",
      to: "2026-12-10",
      transactions: [
        row({
          id: "before",
          occurredOn: "2026-11-30",
          direction: "in",
          amountCents: 9_999,
        }),
        row({
          id: "start",
          occurredOn: "2026-12-01",
          direction: "in",
          amountCents: 1_000,
        }),
        row({ id: "end", occurredOn: "2026-12-10", direction: "out", amountCents: 400 }),
        row({
          id: "after",
          occurredOn: "2026-12-11",
          direction: "out",
          amountCents: 9_999,
        }),
      ],
    });
    expect(result.entriesCents).toBe(1_000);
    expect(result.exitsCents).toBe(400);
    expect(result.grossCount).toBe(2);
    expect(result.consideredCount).toBe(2);
    expect(result.consideredIds).toEqual(["start", "end"]);
  });

  it("refund linked to a purchase outside the period is pending inside it", () => {
    const result = computeRealized({
      from: "2026-12-05",
      to: "2026-12-31",
      transactions: [
        row({
          id: "purchase-december",
          occurredOn: "2026-12-02",
          direction: "out",
          amountCents: 5_000,
        }),
        row({
          id: "refund-later",
          occurredOn: "2026-12-06",
          direction: "in",
          amountCents: 5_000,
          isRefund: true,
          refundOfId: "purchase-december",
        }),
      ],
    });
    expect(result.entriesCents).toBe(0);
    expect(result.exitsCents).toBe(0);
    expect(result.consideredCount).toBe(0);
    expect(result.grossCount).toBe(1);
    expect(result.refunds.pendingIds).toEqual(["refund-later"]);
  });
});

// -------------------------------------------------------------- schema/zod

describe("realized zod validation (shared schemas)", () => {
  const period = { from: "2026-12-01", to: "2026-12-31" };

  it("accepts snake_case db rows and camelCase domain rows identically", () => {
    const snake = computeRealized({
      from: period.from,
      to: period.to,
      transactions: [
        {
          id: "income",
          occurred_on: "2026-12-02",
          direction: "in",
          amount_cents: 25_000,
          is_refund: false,
          refund_of_id: null,
          transfer_id: null,
        },
        {
          id: "coffee",
          occurred_on: "2026-12-03",
          direction: "out",
          amount_cents: 1_500,
          is_refund: false,
          refund_of_id: null,
          transfer_id: null,
        },
      ],
    });
    const camel = computeRealized({
      from: period.from,
      to: period.to,
      transactions: [
        row({
          id: "income",
          occurredOn: "2026-12-02",
          direction: "in",
          amountCents: 25_000,
        }),
        row({
          id: "coffee",
          occurredOn: "2026-12-03",
          direction: "out",
          amountCents: 1_500,
        }),
      ],
    });
    expect(snake).toEqual(camel);
    expect(snake.entriesCents).toBe(25_000);
    expect(snake.exitsCents).toBe(1_500);
  });

  it("rejects float cents, bad dates, bad direction, refund+transfer and inverted period", () => {
    const base = { from: period.from, to: period.to };
    expect(() =>
      parseRealizedInput({
        ...base,
        transactions: [row({ id: "a", amountCents: 12.34 })],
      }),
    ).toThrow();
    expect(() =>
      parseRealizedInput({
        ...base,
        transactions: [row({ id: "a", occurredOn: "10/12/2026" })],
      }),
    ).toThrow();
    expect(() =>
      parseRealizedInput({
        ...base,
        transactions: [row({ id: "a", direction: "entrada" as unknown as "in" })],
      }),
    ).toThrow();
    expect(() =>
      parseRealizedInput({
        ...base,
        transactions: [row({ id: "a", isRefund: true, transferId: "transfer-x" })],
      }),
    ).toThrow(/transfer legs cannot be refunds/);
    expect(() =>
      parseRealizedInput({ from: "2026-12-31", to: "2026-12-01", transactions: [] }),
    ).toThrow();
  });

  it("parseRealizedInput normalizes defaults (isRefund false, null links)", () => {
    const parsed = parseRealizedInput({
      from: period.from,
      to: period.to,
      transactions: [
        {
          id: "only-required",
          occurred_on: "2026-12-05",
          direction: "in",
          amount_cents: 100,
        },
      ],
    });
    expect(parsed.transactions).toEqual([
      {
        id: "only-required",
        occurredOn: "2026-12-05",
        direction: "in",
        amountCents: 100,
        isRefund: false,
        refundOfId: null,
        transferId: null,
      },
    ]);
  });
});
