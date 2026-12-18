import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALELO_CSV_COLUMNS,
  buildExternalHash,
  CAIXA_CSV_COLUMNS,
  CATEGORY_FALLBACK,
  dedupeRows,
  type ExtratoRow,
  parseAleloCsv,
  parseCaixaCsv,
  parseExtratoCsv,
} from "@/lib/domain/csv-import";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const FIXTURES = resolve(REPO_ROOT, "tests/fixtures/financeiro");
const caixaCsv = readFileSync(resolve(FIXTURES, "extrato-2026-12.csv"), "utf8");
const aleloCsv = readFileSync(resolve(FIXTURES, "extrato-2026-alelo.csv"), "utf8");

const caixaRows = parseCaixaCsv(caixaCsv);
const aleloRows = parseAleloCsv(aleloCsv);

function findRow(
  rows: readonly ExtratoRow[],
  predicate: (row: ExtratoRow) => boolean,
): ExtratoRow {
  const found = rows.find(predicate);
  if (!found) throw new Error("row not found in fixture");
  return found;
}

describe("parseCaixaCsv fixture (extrato-2026-12.csv)", () => {
  it("parses all 70 data rows as typed records", () => {
    expect(caixaRows).toHaveLength(70);
    expect(caixaRows.map((row) => row.sourceRow)).toEqual(
      Array.from({ length: 70 }, (_, index) => index + 1),
    );
    for (const row of caixaRows) {
      expect(row.source).toBe("caixa");
      expect(row.occurredOn).toMatch(/^2026-\d{2}-\d{2}$/);
      expect(Number.isSafeInteger(row.amountCents)).toBe(true);
      expect(row.amountCents).toBeGreaterThan(0);
      expect(["in", "out"]).toContain(row.direction);
      expect(row.category.length).toBeGreaterThan(0);
      expect(row.externalHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.card).toBeNull();
      expect(row.cardBrand).toBeNull();
    }
  });

  it("converts BRL amounts to integer cents and derives direction from tipo", () => {
    const smart = caixaRows[0] as ExtratoRow;
    expect(smart.occurredOn).toBe("2026-12-10");
    expect(smart.description).toBe("Smart Travel S.a.");
    expect(smart.tipo).toBe("saida");
    expect(smart.direction).toBe("out");
    expect(smart.amountCents).toBe(26134);
    expect(smart.category).toBe("transporte");
    expect(smart.detail).toBe(
      "Passagem para Trussu/CE (casa da sogra Dido, mãe da Ana) — 2 passagens: Marcelino + Ana",
    );
    expect(smart.fonte).toBe("Comprovante_20261210_231658.pdf");

    const bolsa = findRow(
      caixaRows,
      (row) => row.description === "Programa Bolsa Familia",
    );
    expect(bolsa.tipo).toBe("entrada");
    expect(bolsa.direction).toBe("in");
    expect(bolsa.amountCents).toBe(69100);

    const salary = findRow(caixaRows, (row) => row.amountCents === 380000);
    expect(salary.direction).toBe("in");

    const cdb = findRow(caixaRows, (row) => row.category === "reserva_investimento");
    expect(cdb.amountCents).toBe(200000);
    expect(cdb.direction).toBe("out");
  });

  it("handles quoted commas and a_classificar categories", () => {
    const chairs = findRow(
      caixaRows,
      (row) => row.description === "Jacimar Duarte Da Costa Dimas",
    );
    expect(chairs.detail).toBe("cadeiras; total ~2500, falta ~1400, parcela mensal");
    expect(chairs.amountCents).toBe(40000);

    const ebanx = findRow(caixaRows, (row) => row.description === "Ebanx");
    expect(ebanx.category).toBe(CATEGORY_FALLBACK);
    expect(ebanx.amountCents).toBe(5946);
  });

  it("keeps duplicate rows distinct for dedupe (same external hash)", () => {
    const duplicates = caixaRows.filter(
      (row) =>
        row.occurredOn === "2026-12-14" &&
        row.description === "99 Tecnologia Ltda" &&
        row.amountCents === 1110,
    );
    expect(duplicates).toHaveLength(2);
    expect(duplicates[0]?.externalHash).toBe(duplicates[1]?.externalHash);

    const refunds = caixaRows.filter(
      (row) =>
        row.occurredOn === "2026-12-14" &&
        row.description === "Devolucao Pix 99 Tecnologia Ltda" &&
        row.amountCents === 1110,
    );
    expect(refunds).toHaveLength(2);
    expect(refunds[0]?.externalHash).toBe(refunds[1]?.externalHash);
  });
});

describe("parseAleloCsv fixture (extrato-2026-alelo.csv)", () => {
  it("parses all 66 data rows with card metadata and hash", () => {
    expect(aleloRows).toHaveLength(66);
    expect(aleloRows[0]?.sourceRow).toBe(1);
    for (const row of aleloRows) {
      expect(row.source).toBe("alelo");
      expect(row.card).toMatch(/^\d{4}$/);
      expect(row.cardBrand).not.toBeNull();
      expect(row.amountCents).toBeGreaterThan(0);
      expect(row.externalHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("parses the benefit load row and card fields", () => {
    const first = aleloRows[0] as ExtratoRow;
    expect(first.occurredOn).toBe("2026-06-16");
    expect(first.card).toBe("0014");
    expect(first.cardBrand).toBe("cartao_antigo");
    expect(first.tipo).toBe("entrada");
    expect(first.direction).toBe("in");
    expect(first.amountCents).toBe(100);
    expect(first.category).toBe("beneficio");
    expect(first.description).toBe("DISPONIBILIZACAO DE BENEFICIO DE BENEFÍCIO");
    expect(first.detail).toBe("Carga do cartao cartao_antigo");
    expect(first.fonte).toBe("EXTRATO_JAN_2026_A_NOV_2026.pdf (cartao 0014)");

    const pod = findRow(
      aleloRows,
      (row) => row.description === "PAGUE MENOS 0065" && row.card === "7059",
    );
    expect(pod.cardBrand).toBe("pod_flexivel");
    expect(pod.amountCents).toBe(23548);
    expect(pod.direction).toBe("out");
    expect(pod.category).toBe("farmacia");
  });

  it("handles quoted commas in detail and a_classificar rows", () => {
    const quoted = findRow(aleloRows, (row) => row.description === "0");
    expect(quoted.detail).toBe(
      "Possivel duplicata do MC DONALDS (mesmo valor 70,62) - confirmar",
    );
    expect(quoted.amountCents).toBe(7062);

    const food = findRow(
      aleloRows,
      (row) => row.description === "SOILES FERREIRA UCHOA DE",
    );
    expect(food.category).toBe(CATEGORY_FALLBACK);
    expect(food.amountCents).toBe(53829);
  });

  it("marks the repeated BEMLIMPOFORTALEZA row with the same hash", () => {
    const rows = aleloRows.filter(
      (row) =>
        row.occurredOn === "2026-11-30" &&
        row.description === "BEMLIMPOFORTALEZA" &&
        row.amountCents === 1599,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.externalHash).toBe(rows[1]?.externalHash);
  });
});

describe("buildExternalHash vectors", () => {
  it("matches the fixed sha256 vector for the first Caixa fixture row", () => {
    expect(caixaRows[0]?.externalHash).toBe(
      "136fbc203de941e1aa6687371868d8aba75ddc51f55f683414cd20627a273e0f",
    );
    expect(
      buildExternalHash({
        occurredOn: "2026-12-10",
        description: "Smart Travel S.a.",
        tipo: "saida",
        amountCents: 26134,
        category: "transporte",
        detail:
          "Passagem para Trussu/CE (casa da sogra Dido, mãe da Ana) — 2 passagens: Marcelino + Ana",
      }),
    ).toBe("136fbc203de941e1aa6687371868d8aba75ddc51f55f683414cd20627a273e0f");
  });

  it("matches the fixed sha256 vector for the first Alelo fixture row (with cartao)", () => {
    expect(aleloRows[0]?.externalHash).toBe(
      "42a41fe1d25491c0dc5f8ec3841f5b423a334d75198166e29ad4f6a8873b3898",
    );
    expect(
      buildExternalHash({
        occurredOn: "2026-06-16",
        description: "DISPONIBILIZACAO DE BENEFICIO DE BENEFÍCIO",
        tipo: "entrada",
        amountCents: 100,
        category: "beneficio",
        detail: "Carga do cartao cartao_antigo",
        card: "0014",
      }),
    ).toBe("42a41fe1d25491c0dc5f8ec3841f5b423a334d75198166e29ad4f6a8873b3898");
  });

  it("matches synthetic vectors with empty category fallback and optional card", () => {
    expect(
      buildExternalHash({
        occurredOn: "2026-01-02",
        description: "Padaria, Central",
        tipo: "saida",
        amountCents: 123456,
        category: CATEGORY_FALLBACK,
        detail: "",
      }),
    ).toBe("9cc3ccc9004a76a31e673e349f5548c67570db4e838d2c1f57ac03970ab92771");
    expect(
      buildExternalHash({
        occurredOn: "2026-01-02",
        description: "Padaria, Central",
        tipo: "saida",
        amountCents: 123456,
        category: CATEGORY_FALLBACK,
        detail: null,
        card: "0099",
      }),
    ).toBe("d3222522f9962b3b004a7c4f886446c3afe473cf6e98bedf2f3d452b55b5592a");
    // Caixa and Alelo never collide because Alelo appends the card segment.
    expect(
      buildExternalHash({
        occurredOn: "2026-01-02",
        description: "Padaria, Central",
        tipo: "saida",
        amountCents: 123456,
        category: CATEGORY_FALLBACK,
        detail: null,
      }),
    ).not.toBe(
      buildExternalHash({
        occurredOn: "2026-01-02",
        description: "Padaria, Central",
        tipo: "saida",
        amountCents: 123456,
        category: CATEGORY_FALLBACK,
        detail: null,
        card: "0099",
      }),
    );
  });

  it("normalizes trimming and empty categoria in parsed rows", () => {
    const csv = [
      "data,estabelecimento,tipo,valor,categoria,detalhe,fonte",
      '2026-01-02, Padaria , SAÍDA ," 1.234,56 ",, ,',
    ].join("\n");
    const row = parseCaixaCsv(csv)[0] as ExtratoRow;
    expect(row.description).toBe("Padaria");
    expect(row.tipo).toBe("saida");
    expect(row.direction).toBe("out");
    expect(row.amountCents).toBe(123456);
    expect(row.category).toBe(CATEGORY_FALLBACK);
    expect(row.detail).toBeNull();
    expect(row.fonte).toBeNull();
    expect(row.externalHash).toBe(
      "29e02dda88b59b70b2eadac3b28e40f0d3a1251f04b8044373526a1cd729da72",
    );
  });
});

describe("parseExtratoCsv edge cases", () => {
  it("handles BOM, CRLF, blank lines, quoted commas/escaped quotes and signed amounts", () => {
    const csv = [
      "\uFEFFdata,estabelecimento,tipo,valor,categoria,detalhe,fonte\r\n",
      '2026-01-02,"Padaria, Central",saída,"1.234,56",,"café, pão ""ontem""",nota.pdf\r\n',
      "\r\n",
      "   \r\n",
      '2026-01-03,Reembolso,,"-12,50",estorno,,sem-fonte.pdf\r\n',
      "2026-01-04,Bônus,entrada,+75.00,salario,,",
    ].join("");
    const rows = parseCaixaCsv(csv);
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.sourceRow)).toEqual([1, 2, 3]);

    const [padaria, reembolso, bonus] = rows as [ExtratoRow, ExtratoRow, ExtratoRow];
    expect(padaria.description).toBe("Padaria, Central");
    expect(padaria.detail).toBe('café, pão "ontem"');
    expect(padaria.amountCents).toBe(123456);
    expect(padaria.category).toBe(CATEGORY_FALLBACK);
    expect(padaria.fonte).toBe("nota.pdf");

    expect(reembolso.tipo).toBe("saida");
    expect(reembolso.direction).toBe("out");
    expect(reembolso.amountCents).toBe(1250);
    expect(reembolso.tipo).toBe("saida");
    expect(reembolso.fonte).toBe("sem-fonte.pdf");

    expect(bonus.tipo).toBe("entrada");
    expect(bonus.direction).toBe("in");
    expect(bonus.amountCents).toBe(7500);
    expect(bonus.detail).toBeNull();
    expect(bonus.fonte).toBeNull();
  });

  it("rejects invalid headers, rows and conflicting signs", () => {
    expect(() =>
      parseExtratoCsv("caixa", "data,estabelecimento,tipo,valor,categoria,detalhe\n"),
    ).toThrow(/missing column\(s\): fonte/);
    expect(() => parseCaixaCsv("")).toThrow(/is empty/);
    expect(() =>
      parseCaixaCsv(
        "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n2026-01-02,X,saida,abc,,,",
      ),
    ).toThrow(/row 1/);
    expect(() =>
      parseCaixaCsv(
        "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n2026-01-02,X,entrada,-10,,,",
      ),
    ).toThrow(/conflicts with tipo/);
    expect(() =>
      parseCaixaCsv(
        "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n2026-01-02,X,saida,0,,,",
      ),
    ).toThrow(/row 1/);
    expect(() =>
      parseCaixaCsv(
        "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n2026-13-40,X,saida,10,,,",
      ),
    ).toThrow(/row 1/);
    expect(() =>
      parseCaixaCsv(
        "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n2026-01-02,X,saida,10,,,extra,cell",
      ),
    ).toThrow(/cells/);
  });

  it("requires Alelo-specific columns", () => {
    expect(() =>
      parseExtratoCsv(
        "alelo",
        `${CAIXA_CSV_COLUMNS.join(",")}\n2026-01-02,X,saida,10,,,`,
      ),
    ).toThrow(/missing column\(s\): cartao, bandeira/);
    expect(ALELO_CSV_COLUMNS).toContain("cartao");
    expect(CAIXA_CSV_COLUMNS).not.toContain("cartao");
  });
});

describe("dedupeRows", () => {
  it("imports the two fixtures twice: second import inserts 0 and reports 136 duplicates", () => {
    const allRows = [...caixaRows, ...aleloRows];
    expect(allRows).toHaveLength(136);

    const first = dedupeRows(allRows, []);
    // In-batch collisions match the unique `external_hash` constraint:
    // 2 repeated Caixa rows (11.10 pair) + 1 repeated Alelo row (15.99).
    expect(first.inserted).toHaveLength(133);
    expect(first.duplicates).toHaveLength(3);
    expect(first.inserted.length + first.duplicates.length).toBe(allRows.length);
    expect(
      first.duplicates.every((row) => row.source === "caixa" || row.source === "alelo"),
    );

    const second = dedupeRows(allRows, first.inserted);
    expect(second.inserted).toHaveLength(0);
    expect(second.duplicates).toHaveLength(136);

    const secondFromHashes = dedupeRows(
      allRows,
      new Set(first.inserted.map((row) => row.externalHash)),
    );
    expect(secondFromHashes.inserted).toHaveLength(0);
    expect(secondFromHashes.duplicates).toHaveLength(136);

    const secondFromStrings = dedupeRows(
      allRows,
      first.inserted.map((row) => row.externalHash),
    );
    expect(secondFromStrings.inserted).toHaveLength(0);
    expect(secondFromStrings.duplicates).toHaveLength(136);
  });

  it("dedupes each fixture independently and rejects partial overlap", () => {
    const firstCaixa = dedupeRows(caixaRows, []);
    expect(firstCaixa.inserted).toHaveLength(68);
    expect(firstCaixa.duplicates).toHaveLength(2);
    const secondCaixa = dedupeRows(caixaRows, firstCaixa.inserted);
    expect(secondCaixa.inserted).toHaveLength(0);
    expect(secondCaixa.duplicates).toHaveLength(70);

    const firstAlelo = dedupeRows(aleloRows, []);
    expect(firstAlelo.inserted).toHaveLength(65);
    expect(firstAlelo.duplicates).toHaveLength(1);
    const secondAlelo = dedupeRows(aleloRows, firstAlelo.inserted);
    expect(secondAlelo.inserted).toHaveLength(0);
    expect(secondAlelo.duplicates).toHaveLength(66);

    const partlyExisting = new Set([caixaRows[0]?.externalHash ?? ""]);
    const partial = dedupeRows(caixaRows, partlyExisting);
    expect(partial.inserted).toHaveLength(67);
    expect(partial.duplicates).toHaveLength(3);
    expect(partial.duplicates[0]?.sourceRow).toBe(1);
  });

  it("treats caixa and alelo rows with identical visible fields as distinct", () => {
    const caixa = parseCaixaCsv(
      "data,estabelecimento,tipo,valor,categoria,detalhe,fonte\n2026-01-02,Mercado,saida,10.00,comida,compra,x.pdf",
    );
    const alelo = parseAleloCsv(
      "data,cartao,bandeira,tipo,valor,categoria,estabelecimento,detalhe,fonte\n2026-01-02,0012,refeicao,saida,10.00,comida,Mercado,compra,x.pdf",
    );
    const result = dedupeRows(
      [...(caixa as [ExtratoRow]), ...(alelo as [ExtratoRow])],
      [],
    );
    expect(result.inserted).toHaveLength(2);
    expect(result.duplicates).toHaveLength(0);
    expect(caixa[0]?.externalHash).not.toBe(alelo[0]?.externalHash);
  });
});
