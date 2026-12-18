import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  INITIAL_PREVIEW_STATE,
  parseImportSource,
  parseSourceChoice,
  readCsvFromForm,
} from "@/app/importar/_lib/state";
import { dedupeRows, parseAleloCsv, parseCaixaCsv } from "@/lib/domain/csv-import";
import {
  buildImportPreview,
  detectImportSource,
  normalizeFilename,
  qualifyDuplicateOccurrences,
} from "@/lib/import/csv-source";
import {
  planBillReconciliation,
  type ReconcileBill,
  type ReconcileTransaction,
} from "@/lib/import/reconcile";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const FIXTURES = resolve(REPO_ROOT, "tests/fixtures/financeiro");
const caixaCsv = readFileSync(resolve(FIXTURES, "extrato-2026-12.csv"), "utf8");
const aleloCsv = readFileSync(resolve(FIXTURES, "extrato-2026-alelo.csv"), "utf8");

const caixaRows = parseCaixaCsv(caixaCsv);
const aleloRows = parseAleloCsv(aleloCsv);
const caixaHashes = qualifyDuplicateOccurrences(caixaRows).map((row) => row.externalHash);
const aleloHashes = qualifyDuplicateOccurrences(aleloRows).map((row) => row.externalHash);

describe("detectImportSource", () => {
  it("detects the caixa statement by its header", () => {
    expect(detectImportSource(caixaCsv)).toBe("caixa");
  });

  it("detects the alelo statement by the cartao column", () => {
    expect(detectImportSource(aleloCsv)).toBe("alelo");
  });

  it("handles BOM, CRLF and quoted headers", () => {
    const header =
      '\uFEFF"data","cartao","bandeira","tipo","valor","categoria","estabelecimento","detalhe","fonte"\r\n';
    expect(detectImportSource(header)).toBe("alelo");
    const caixaHeader = "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\r\n";
    expect(detectImportSource(caixaHeader)).toBe("caixa");
  });

  it("returns null for unknown or empty input", () => {
    expect(detectImportSource("")).toBeNull();
    expect(detectImportSource("foo,bar\n1,2")).toBeNull();
    expect(detectImportSource("data,valor\n2026-12-01,10.00")).toBeNull();
  });
});

describe("qualifyDuplicateOccurrences (parity with import-fixtures)", () => {
  it("gives every fixture line a distinct hash (identical pairs qualified)", () => {
    const caixa = qualifyDuplicateOccurrences(caixaRows);
    const alelo = qualifyDuplicateOccurrences(aleloRows);
    expect(new Set(caixa.map((row) => row.externalHash)).size).toBe(70);
    expect(new Set(alelo.map((row) => row.externalHash)).size).toBe(66);
    // Only the 2/1 lines identical in every hashed field are qualified.
    expect(caixa.filter((row) => !/^[0-9a-f]{64}$/.test(row.externalHash))).toHaveLength(
      0,
    );
    expect(alelo.filter((row) => !/^[0-9a-f]{64}$/.test(row.externalHash))).toHaveLength(
      0,
    );
  });

  it("keeps the canonical hash for the first occurrence and is deterministic", () => {
    const qualified = qualifyDuplicateOccurrences(caixaRows);
    expect(qualified[0]?.externalHash).toBe(caixaRows[0]?.externalHash);
    const again = qualifyDuplicateOccurrences(caixaRows);
    expect(again.map((row) => row.externalHash)).toEqual(
      qualified.map((row) => row.externalHash),
    );
    const firstImport = dedupeRows(qualified, []);
    expect(firstImport.inserted).toHaveLength(70);
    expect(firstImport.duplicates).toHaveLength(0);
    const secondImport = dedupeRows(again, new Set(caixaHashes));
    expect(secondImport.inserted).toHaveLength(0);
    expect(secondImport.duplicates).toHaveLength(70);
  });
});

describe("buildImportPreview", () => {
  it("marks every caixa line as new against an empty ledger", () => {
    const result = buildImportPreview({
      source: "caixa",
      csv: caixaCsv,
      filename: "extrato-2026-12.csv",
      existingHashes: [],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.source).toBe("caixa");
    expect(result.preview.lines).toBe(70);
    expect(result.preview.newCount).toBe(70);
    expect(result.preview.duplicateCount).toBe(0);
    expect(result.preview.fileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.preview.sample).toHaveLength(10);
    expect(result.preview.sample.every((row) => row.status === "nova")).toBe(true);
    expect(result.preview.sample[0]).toMatchObject({
      sourceRow: 1,
      occurredOn: "2026-12-10",
      description: "Smart Travel S.a.",
      direction: "out",
      amountCents: 26134,
      category: "transporte",
      status: "nova",
    });
  });

  it("reports 0 new / N duplicates when the fixture is already in the ledger", () => {
    const caixa = buildImportPreview({
      source: "caixa",
      csv: caixaCsv,
      filename: "extrato-2026-12.csv",
      existingHashes: caixaHashes,
    });
    const alelo = buildImportPreview({
      source: "alelo",
      csv: aleloCsv,
      filename: "extrato-2026-alelo.csv",
      existingHashes: aleloHashes,
    });
    expect(caixa.ok).toBe(true);
    expect(alelo.ok).toBe(true);
    if (!caixa.ok || !alelo.ok) return;
    expect(caixa.preview.newCount).toBe(0);
    expect(caixa.preview.duplicateCount).toBe(70);
    expect(caixa.preview.sample.every((row) => row.status === "duplicada")).toBe(true);
    expect(alelo.preview.newCount).toBe(0);
    expect(alelo.preview.duplicateCount).toBe(66);
    expect(alelo.preview.lines).toBe(66);
  });

  it("counts new vs duplicate per row on a partial ledger", () => {
    const existing = new Set(caixaHashes.slice(0, 5));
    const result = buildImportPreview({
      source: "caixa",
      csv: caixaCsv,
      filename: "extrato-2026-12.csv",
      existingHashes: existing,
      sampleLimit: 8,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.newCount).toBe(65);
    expect(result.preview.duplicateCount).toBe(5);
    expect(result.preview.sample).toHaveLength(8);
    expect(
      result.preview.sample.filter((row) => row.status === "duplicada"),
    ).toHaveLength(5);
  });

  it("returns a pt-BR-friendly error message for malformed CSV", () => {
    const result = buildImportPreview({
      source: "caixa",
      csv: "data,estabelecimento\n2026-12-10,Loja\n",
      filename: "quebrado.csv",
      existingHashes: [],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("missing column");
  });

  it("normalizes empty filenames", () => {
    expect(normalizeFilename("  ", "caixa")).toBe("extrato-caixa.csv");
    expect(normalizeFilename(" meu extrato.csv\n", "alelo")).toBe("meu extrato.csv");
  });
});

describe("planBillReconciliation (§3.14)", () => {
  const galinhasBill: ReconcileBill = {
    id: "galinhas-jean",
    description: "3 galinhas + 1 galo (restante)",
    kind: "pagar",
    amountMinCents: 11_000,
    amountMaxCents: 11_000,
    precision: "exact",
    dueOn: "2026-12-18",
    status: "aberto",
    paidTransactionId: null,
  };

  const fixtureTransactions: ReconcileTransaction[] = caixaRows.map((row) => ({
    id: `caixa-${row.sourceRow}`,
    occurredOn: row.occurredOn,
    direction: row.direction,
    amountCents: row.amountCents,
    description: row.description,
    categoryName: row.category,
  }));

  it("matches the 18/12 R$ 110,00 galinhas saída on the fixture ledger", () => {
    const plan = planBillReconciliation([galinhasBill], fixtureTransactions);
    expect(plan.ambiguous).toHaveLength(0);
    expect(plan.matches).toHaveLength(1);
    const match = plan.matches[0];
    expect(match?.bill.id).toBe("galinhas-jean");
    expect(match?.transaction.occurredOn).toBe("2026-12-18");
    expect(match?.transaction.amountCents).toBe(11_000);
    expect(match?.transaction.description).toContain("Jean Carlos");
    expect(match?.transaction.categoryName).toBe("animais_galinheiro");
  });

  it("does not reconcile an already paid bill (idempotent re-import)", () => {
    const paid: ReconcileBill = {
      ...galinhasBill,
      status: "pago",
      paidTransactionId: "caixa-70",
    };
    const plan = planBillReconciliation([paid], fixtureTransactions);
    expect(plan.matches).toHaveLength(0);
    expect(plan.ambiguous).toHaveLength(0);
  });

  it("never reuses a transaction already linked from another bill", () => {
    const other: ReconcileBill = {
      ...galinhasBill,
      id: "outra-conta",
      description: "Outra conta Jean",
      paidTransactionId: "caixa-70",
      status: "aberto",
    };
    const plan = planBillReconciliation([other], fixtureTransactions);
    expect(plan.matches).toHaveLength(0);
  });

  it("flags ambiguity instead of guessing when two saídas are equivalent", () => {
    const rangeBill: ReconcileBill = {
      ...galinhasBill,
      description: "Galinhas Jean",
      amountMinCents: 10_000,
      amountMaxCents: 12_000,
      precision: "range",
    };
    const plan = planBillReconciliation([rangeBill], fixtureTransactions);
    expect(plan.matches).toHaveLength(0);
    expect(plan.ambiguous).toHaveLength(1);
    expect(plan.ambiguous[0]?.candidateIds).toHaveLength(2);
  });

  it("ignores saídas outside the amount/date window or without text match", () => {
    const wrongAmount: ReconcileBill = {
      ...galinhasBill,
      amountMinCents: 11_111,
      amountMaxCents: 11_111,
    };
    const farDue: ReconcileBill = { ...galinhasBill, dueOn: "2026-12-30" };
    const unrelated: ReconcileBill = {
      ...galinhasBill,
      description: "Conta de luz",
      id: "energia",
    };
    const plan = planBillReconciliation(
      [wrongAmount, farDue, unrelated],
      fixtureTransactions,
    );
    expect(plan.matches).toHaveLength(0);
    expect(plan.ambiguous).toHaveLength(0);
  });

  it("ignores transfers, refunds, income and receber bills", () => {
    const tx: ReconcileTransaction = {
      id: "tx-1",
      occurredOn: "2026-12-18",
      direction: "out",
      amountCents: 11_000,
      description: "Jean Carlos Bandeira Brito",
      categoryName: "animais_galinheiro",
    };
    const variants: ReconcileTransaction[] = [
      { ...tx, id: "transfer", transferId: "t-1" },
      { ...tx, id: "refund", isRefund: true },
      { ...tx, id: "income", direction: "in" },
    ];
    const plan = planBillReconciliation([galinhasBill], variants);
    expect(plan.matches).toHaveLength(0);
    const receberBill: ReconcileBill = { ...galinhasBill, kind: "receber" };
    const plan2 = planBillReconciliation([receberBill], [tx]);
    expect(plan2.matches).toHaveLength(0);
  });
});

describe("importar form state helpers", () => {
  it("parses source choices safely", () => {
    expect(parseSourceChoice("auto")).toBe("auto");
    expect(parseSourceChoice("caixa")).toBe("caixa");
    expect(parseSourceChoice("alelo")).toBe("alelo");
    expect(parseSourceChoice("outro")).toBeNull();
    expect(parseSourceChoice(null)).toBeNull();
    expect(parseImportSource("caixa")).toBe("caixa");
    expect(parseImportSource("alelo")).toBe("alelo");
    expect(parseImportSource("auto")).toBeNull();
    expect(INITIAL_PREVIEW_STATE.status).toBe("idle");
  });

  it("reads pasted CSV when no file is uploaded", async () => {
    const form = new FormData();
    form.set("conteudo", "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n");
    form.set("nomeArquivo", " colado.csv ");
    const result = await readCsvFromForm(form);
    expect(result).toEqual({
      ok: true,
      csv: "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n",
      filename: "colado.csv",
    });
  });

  it("prefers an uploaded file over pasted text", async () => {
    const form = new FormData();
    form.set(
      "arquivo",
      new File([caixaCsv], "extrato-2026-12.csv", { type: "text/csv" }),
    );
    form.set("conteudo", "texto colado antigo");
    const result = await readCsvFromForm(form);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.filename).toBe("extrato-2026-12.csv");
    expect(result.csv).toBe(caixaCsv);
  });

  it("rejects an empty submission", async () => {
    const result = await readCsvFromForm(new FormData());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("Envie um arquivo CSV");
  });
});
