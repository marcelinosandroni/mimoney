import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  computeRefundNet,
  findRefundPairs,
  isPurchaseFullyRefunded,
  netRefundAdjustments,
  pairRefunds,
  parseRefundLedger,
  type RefundLedgerRow,
} from "@/lib/domain/refunds";

// ----------------------------------------------------------- fixture loading

const FIXTURES = resolve(
  fileURLToPath(new URL("../fixtures/financeiro/", import.meta.url)),
);
const PERIOD_FROM = "2026-11-30";
const PERIOD_TO = "2026-12-18";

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

/** Raw ledger rows (no pre-linked refundOfId): pairing must resolve them. */
function fixtureRows(): RefundLedgerRow[] {
  const sources: Array<{ name: string; file: string }> = [
    { name: "caixa", file: "extrato-2026-12.csv" },
    { name: "alelo", file: "extrato-2026-alelo.csv" },
  ];
  const rows: RefundLedgerRow[] = [];
  for (const source of sources) {
    const records = parseCsv(readFileSync(resolve(FIXTURES, source.file), "utf8"));
    records.forEach((record, index) => {
      const data = record.data ?? "";
      rows.push({
        id: `${source.name}:${index}`,
        occurred_on: data,
        direction: record.tipo === "entrada" ? "in" : "out",
        amount_cents: parseBrlCents(record.valor ?? ""),
        is_refund: isRefundCsvRow(record),
        refund_of_id: null,
        transfer_id:
          record.categoria === "reserva_investimento" ? `transfer:cdb:${data}` : null,
        categoria: record.categoria ?? "",
        estabelecimento: record.estabelecimento ?? "",
        detalhe: record.detalhe ?? "",
      });
    });
  }
  return rows;
}

function row(overrides: Partial<RefundLedgerRow> & { id: string }): RefundLedgerRow {
  return {
    occurredOn: "2026-12-10",
    direction: "out",
    amountCents: 10_000,
    isRefund: false,
    refundOfId: null,
    transferId: null,
    ...overrides,
  };
}

// ------------------------------------------------------------- golden 609,45

describe("pairRefunds + computeRefundNet — golden 30/11–18/12", () => {
  const raw = fixtureRows();
  const pairing = pairRefunds(raw);
  const net = computeRefundNet(raw, { autoPair: true });

  it("total de estornos é R$ 609,45", () => {
    expect(net.totalCount).toBe(9);
    expect(net.totalCents).toBe(60_945);
  });

  it("R$ 429,45 pareado sai dos dois lados (entradas e saídas)", () => {
    expect(pairing.pairedCents).toBe(42_945);
    expect(pairing.pairs).toHaveLength(8);
    expect(net.pairedCount).toBe(8);
    expect(net.pairedCents).toBe(42_945);
    expect(net.entriesReductionCents).toBe(60_945);
    expect(net.exitsReductionCents).toBe(42_945);
    expect(net.netDeltaCents).toBe(-18_000);
  });

  it("R$ 180,00 (Beach Class) sem compra no período só sai das entradas e fica pendente", () => {
    expect(pairing.unpairedRefundIds).toHaveLength(1);
    expect(pairing.pendingCents).toBe(18_000);
    expect(net.pendingCount).toBe(1);
    expect(net.pendingCents).toBe(18_000);
    const pendingId = net.pendingIds[0];
    const pendingRow = raw.find((entry) => entry.id === pendingId);
    expect(pendingRow?.amount_cents).toBe(18_000);
    expect(String(pendingRow?.detalhe ?? "")).toContain("Beach Class");
  });

  it("6 compras anuladas (20.474) e 2 parciais (3.000 e 26.134)", () => {
    expect(net.annulledPurchaseIds).toHaveLength(6);
    expect(net.partialRefundPurchaseIds).toHaveLength(2);
    const annulledCents = net.purchases
      .filter((purchase) => purchase.kind === "full")
      .reduce((total, purchase) => total + purchase.purchaseCents, 0);
    expect(annulledCents).toBe(20_474);
    const partials = net.purchases
      .filter((purchase) => purchase.kind === "partial")
      .map((purchase) => ({
        purchaseCents: purchase.purchaseCents,
        refundedCents: purchase.refundedCents,
        netExitCents: purchase.netExitCents,
      }))
      .sort((a, b) => a.purchaseCents - b.purchaseCents);
    expect(partials).toEqual([
      { purchaseCents: 3_000, refundedCents: 1_139, netExitCents: 1_861 },
      { purchaseCents: 26_134, refundedCents: 21_332, netExitCents: 4_802 },
    ]);
  });

  it("refunds nunca são pareados com perna de transferência (CDB)", () => {
    const spent = new Set(pairing.pairs.map((pair) => pair.purchaseId));
    for (const entry of raw) {
      if (entry.transfer_id != null) {
        expect(spent.has(String(entry.id))).toBe(false);
      }
    }
  });

  it("links explícitos persistidos reproduzem o mesmo líquido sem auto-parear", () => {
    const resolved = raw.map((entry) => ({ ...entry }));
    for (const pair of pairing.pairs) {
      const refund = resolved.find((entry) => entry.id === pair.refundId);
      if (refund) refund.refundOfId = pair.purchaseId;
    }
    const explicit = computeRefundNet(resolved, { autoPair: false });
    expect(explicit.pairedCents).toBe(42_945);
    expect(explicit.pendingCents).toBe(18_000);
    expect(explicit.exitsReductionCents).toBe(42_945);
    expect(explicit.netDeltaCents).toBe(-18_000);
    expect(explicit.pendingIds).toEqual(net.pendingIds);
  });

  it("filtro de período não altera leitura do período golden", () => {
    const inPeriod = raw.filter(
      (entry) =>
        String(entry.occurred_on) >= PERIOD_FROM &&
        String(entry.occurred_on) <= PERIOD_TO,
    );
    const netInPeriod = computeRefundNet(
      inPeriod.filter(
        (entry) => entry.is_refund === true || String(entry.occurred_on) >= "2026-11-20",
      ),
      { autoPair: true },
    );
    expect(netInPeriod.totalCents).toBe(60_945);
    expect(netInPeriod.pairedCents).toBe(42_945);
    expect(netInPeriod.pendingCents).toBe(18_000);
  });
});

// --------------------------------------------------------------- unit rules

describe("computeRefundNet — rules", () => {
  it("estorno pendente só sai das entradas", () => {
    const result = computeRefundNet([
      row({ id: "income", direction: "in", amountCents: 50_000 }),
      row({ id: "lunch", direction: "out", amountCents: 10_000 }),
      row({
        id: "refund-beach",
        direction: "in",
        amountCents: 18_000,
        isRefund: true,
        category: "estorno",
        detail: "pagamento cancelado",
      }),
    ]);
    expect(result.entriesReductionCents).toBe(18_000);
    expect(result.exitsReductionCents).toBe(0);
    expect(result.netDeltaCents).toBe(-18_000);
    expect(result.pendingIds).toEqual(["refund-beach"]);
    expect(result.pendingCents).toBe(18_000);
  });

  it("estorno pareado integral sai dos dois lados e anula a compra", () => {
    const result = computeRefundNet(
      [
        row({
          id: "purchase",
          direction: "out",
          amountCents: 11_100,
          categoria: "transporte",
        }),
        row({
          id: "refund",
          direction: "in",
          amountCents: 11_100,
          isRefund: true,
          refundOfId: "purchase",
          categoria: "estorno",
        }),
      ],
      { autoPair: false },
    );
    expect(result.entriesReductionCents).toBe(11_100);
    expect(result.exitsReductionCents).toBe(11_100);
    expect(result.netDeltaCents).toBe(0);
    expect(result.annulledPurchaseIds).toEqual(["purchase"]);
    expect(result.partialRefundPurchaseIds).toEqual([]);
    expect(result.purchases[0]).toMatchObject({
      purchaseId: "purchase",
      reductionCents: 11_100,
      netExitCents: 0,
      kind: "full",
    });
  });

  it("estorno parcial mantém a compra com saída líquida", () => {
    const result = computeRefundNet(
      [
        row({
          id: "purchase",
          direction: "out",
          amountCents: 30_000,
          categoria: "conta_secundaria",
        }),
        row({
          id: "refund",
          direction: "in",
          amountCents: 11_390,
          isRefund: true,
          refundOfId: "purchase",
        }),
      ],
      { autoPair: false },
    );
    expect(result.entriesReductionCents).toBe(11_390);
    expect(result.exitsReductionCents).toBe(11_390);
    expect(result.netDeltaCents).toBe(0);
    expect(result.annulledPurchaseIds).toEqual([]);
    expect(result.partialRefundPurchaseIds).toEqual(["purchase"]);
    expect(result.purchases[0]).toMatchObject({
      purchaseId: "purchase",
      refundedCents: 11_390,
      netExitCents: 18_610,
      kind: "partial",
    });
  });

  it("múltiplos estornos explícitos somando o valor anulam a compra", () => {
    const result = computeRefundNet(
      [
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
      { autoPair: false },
    );
    expect(result.pairedCount).toBe(2);
    expect(result.pairedCents).toBe(10_000);
    expect(result.exitsReductionCents).toBe(10_000);
    expect(result.annulledPurchaseIds).toEqual(["purchase"]);
  });

  it("estorno vinculado a compra fora do período permanece pendente", () => {
    const result = computeRefundNet(
      [
        row({
          id: "refund",
          occurredOn: "2026-12-06",
          direction: "in",
          amountCents: 5_000,
          isRefund: true,
          refundOfId: "purchase-outside-period",
        }),
      ],
      { autoPair: false },
    );
    expect(result.pendingIds).toEqual(["refund"]);
    expect(result.pendingCents).toBe(5_000);
    expect(result.exitsReductionCents).toBe(0);
  });
});

describe("pairRefunds — deterministic pairing", () => {
  it("valor exato prefere a compra do mesmo dia", () => {
    const result = pairRefunds([
      row({ id: "p-old", occurredOn: "2026-12-01", amountCents: 5_000 }),
      row({ id: "p-same", occurredOn: "2026-12-10", amountCents: 5_000 }),
      row({
        id: "r1",
        occurredOn: "2026-12-10",
        direction: "in",
        amountCents: 5_000,
        isRefund: true,
      }),
    ]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0]).toMatchObject({
      refundId: "r1",
      purchaseId: "p-same",
      kind: "full",
      source: "auto",
    });
    expect(result.unpairedPurchaseIds).toEqual(["p-old"]);
  });

  it("não pareia com perna de transferência nem com outro estorno", () => {
    const result = pairRefunds([
      row({ id: "cdb", direction: "out", amountCents: 20_000, transferId: "t1" }),
      row({ id: "refund-other", direction: "in", amountCents: 20_000, isRefund: true }),
      row({
        id: "refund-target",
        direction: "in",
        amountCents: 20_000,
        isRefund: true,
      }),
    ]);
    expect(result.pairs).toEqual([]);
    expect(result.pendingCents).toBe(40_000);
    expect(result.unpairedRefundIds).toEqual(["refund-other", "refund-target"]);
  });

  it("parcial exige compatibilidade (categoria citada) e respeita maxDays", () => {
    const incompatible = pairRefunds([
      row({
        id: "big",
        occurredOn: "2026-12-10",
        amountCents: 50_000,
        categoria: "presente_natal_familia",
        estabelecimento: "Loja X",
      }),
      row({
        id: "r",
        occurredOn: "2026-12-11",
        direction: "in",
        amountCents: 5_000,
        isRefund: true,
        categoria: "estorno",
        detail: "pagamento cancelado",
      }),
    ]);
    expect(incompatible.pairs).toEqual([]);

    const compatible = pairRefunds([
      row({
        id: "big",
        occurredOn: "2026-12-10",
        amountCents: 50_000,
        categoria: "conta_secundaria",
        estabelecimento: "Ana",
      }),
      row({
        id: "r",
        occurredOn: "2026-12-11",
        direction: "in",
        amountCents: 5_000,
        isRefund: true,
        categoria: "estorno",
        detail: "troco da conta_secundaria",
      }),
    ]);
    expect(compatible.pairs).toHaveLength(1);
    expect(compatible.pairs[0]).toMatchObject({ kind: "partial", purchaseId: "big" });

    const tooOld = pairRefunds(
      [
        row({
          id: "big",
          occurredOn: "2026-12-01",
          amountCents: 50_000,
          categoria: "conta_secundaria",
        }),
        row({
          id: "r",
          occurredOn: "2026-12-20",
          direction: "in",
          amountCents: 5_000,
          isRefund: true,
          detail: "conta_secundaria",
        }),
      ],
      { maxDays: 7 },
    );
    expect(tooOld.pairs).toEqual([]);
  });
});

describe("refunds zod validation", () => {
  it("aceita linhas snake_case e camelCase de forma idêntica", () => {
    const snake = parseRefundLedger([
      {
        id: "r",
        occurred_on: "2026-12-10",
        direction: "in",
        amount_cents: 1_000,
        is_refund: true,
        refund_of_id: "p",
      },
    ]);
    const camel = parseRefundLedger([
      row({
        id: "r",
        occurredOn: "2026-12-10",
        direction: "in",
        amountCents: 1_000,
        isRefund: true,
        refundOfId: "p",
      }),
    ]);
    expect(snake).toEqual(camel);
  });

  it("rejeita estorno em perna de transferência, estorno 'out', float e data inválida", () => {
    expect(() =>
      parseRefundLedger([
        row({
          id: "bad",
          direction: "in",
          amountCents: 1_000,
          isRefund: true,
          transferId: "t1",
        }),
      ]),
    ).toThrow(/transfer legs cannot be refunds/);
    expect(() =>
      parseRefundLedger([
        row({ id: "bad", direction: "out", amountCents: 1_000, isRefund: true }),
      ]),
    ).toThrow(/direction must be 'in'/);
    expect(() =>
      parseRefundLedger([
        row({ id: "bad", occurredOn: "2026-12-10", direction: "in", amountCents: 12.34 }),
      ]),
    ).toThrow();
    expect(() =>
      parseRefundLedger([
        row({ id: "bad", occurredOn: "10/12/2026", direction: "in", amountCents: 1_000 }),
      ]),
    ).toThrow();
  });
});

// ---------------------------------------------------------- TASK-1.6 helpers

describe("TASK-1.6 helpers (findRefundPairs / isPurchaseFullyRefunded / netRefundAdjustments)", () => {
  it("expõe os helpers do brief com o mesmo comportamento do domínio", () => {
    expect(findRefundPairs).toBe(pairRefunds);
    expect(netRefundAdjustments).toBe(computeRefundNet);
    expect(isPurchaseFullyRefunded(1_110, 1_110)).toBe(true);
    expect(isPurchaseFullyRefunded(26_134, 21_332)).toBe(false);
    expect(isPurchaseFullyRefunded(0, 0)).toBe(false);

    const raw = fixtureRows();
    const net = netRefundAdjustments(raw, { autoPair: true });
    expect(net.totalCents).toBe(60_945);
    expect(net.pairedCents).toBe(42_945);
    expect(net.pendingCents).toBe(18_000);
    expect(net.annulledPurchaseIds).toHaveLength(6);
    expect(findRefundPairs(raw).pairs).toHaveLength(8);
  });
});
