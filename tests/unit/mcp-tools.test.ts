import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import type { BalanceAccount } from "@/lib/domain/balance";
import type { Bill } from "@/lib/domain/schemas";
import {
  findTool,
  listToolsForScope,
  registeredToolNames,
  type ToolContext,
  type ToolDefinition,
} from "@/lib/mcp/registry";
import {
  buildReadTools,
  formatBrl,
  type ReadSource,
  type SourceTransaction,
  todaySaoPaulo,
} from "@/lib/mcp/tools/read";

/**
 * TASK-3.3 — MCP read tools over `lib/domain`.
 *
 * The tools themselves are pure (source injected), so these tests run the real
 * domain modules over a small synthetic ledger that exercises every rule of
 * plan §3: estornos (integral/parcial/pendente), transferências neutras,
 * cartões fora do disponível, contas fora do caixa, previsão com cenários.
 */

const OWNER = "owner-1";
const CONTEXT: ToolContext = { tokenId: "token-1", ownerId: OWNER, scope: "read" };

// ------------------------------------------------------------------ fixtures

const ACCOUNTS: BalanceAccount[] = [
  {
    id: "caixa",
    name: "Caixa",
    kind: "cash",
    usable: true,
    outside_balance: false,
    opening_cents: 100_000,
  },
  {
    id: "c6",
    name: "C6",
    kind: "bank",
    usable: true,
    outside_balance: false,
    opening_cents: 139,
  },
  {
    id: "cdb",
    name: "CDB 100% CDI",
    kind: "liquidity",
    usable: true,
    outside_balance: false,
    opening_cents: 0,
  },
  {
    id: "va",
    name: "VA",
    kind: "card",
    usable: true,
    outside_balance: false,
    opening_cents: 0,
    card_mask: "5011",
  },
  {
    id: "pod",
    name: "POD",
    kind: "card",
    usable: false,
    outside_balance: true,
    opening_cents: 2_681,
    card_mask: "7059",
  },
  {
    id: "vr",
    name: "VR",
    kind: "card",
    usable: false,
    outside_balance: true,
    opening_cents: 0,
    card_mask: "0012",
  },
  {
    id: "bloqueada",
    name: "Conta bloqueada",
    kind: "bank",
    usable: true,
    outside_balance: true,
    opening_cents: 50_000,
  },
];

function tx(
  overrides: Partial<SourceTransaction> &
    Pick<
      SourceTransaction,
      "id" | "occurredOn" | "accountId" | "direction" | "amountCents"
    >,
): SourceTransaction {
  const account = ACCOUNTS.find((candidate) => candidate.id === overrides.accountId);
  return {
    accountName: account?.name ?? overrides.accountId,
    categoryId: null,
    categoryName: null,
    description: "",
    detail: null,
    isRefund: false,
    refundOfId: null,
    transferId: null,
    source: "csv_import",
    ...overrides,
  };
}

const TRANSACTIONS: SourceTransaction[] = [
  tx({
    id: "t01",
    occurredOn: "2026-12-01",
    accountId: "caixa",
    direction: "in",
    amountCents: 500_000,
    categoryId: "cat-salario",
    categoryName: "salario_vale",
    description: "Salário",
  }),
  tx({
    id: "t02",
    occurredOn: "2026-12-02",
    accountId: "caixa",
    direction: "out",
    amountCents: 12_000,
    categoryId: "cat-comida",
    categoryName: "comida",
    description: "Mercado",
  }),
  tx({
    id: "t03",
    occurredOn: "2026-12-02",
    accountId: "va",
    direction: "out",
    amountCents: 3_000,
    categoryId: "cat-comida",
    categoryName: "comida",
    description: "Mercado VA",
  }),
  tx({
    id: "t04",
    occurredOn: "2026-12-03",
    accountId: "caixa",
    direction: "out",
    amountCents: 5_000,
    categoryId: "cat-farmacia",
    categoryName: "farmacia",
    description: "Farmácia",
    detail: "Drogasil",
  }),
  tx({
    id: "t05",
    occurredOn: "2026-12-03",
    accountId: "caixa",
    direction: "in",
    amountCents: 5_000,
    categoryId: "cat-estorno",
    categoryName: "estorno",
    description: "Estorno Farmácia",
    isRefund: true,
    refundOfId: "t04",
  }),
  tx({
    id: "t06",
    occurredOn: "2026-12-04",
    accountId: "caixa",
    direction: "out",
    amountCents: 20_000,
    categoryId: "cat-compras",
    categoryName: "compras_marcelino",
    description: "Compras",
  }),
  tx({
    id: "t07",
    occurredOn: "2026-12-05",
    accountId: "caixa",
    direction: "in",
    amountCents: 4_000,
    categoryId: "cat-estorno",
    categoryName: "estorno",
    description: "Estorno parcial",
    isRefund: true,
    refundOfId: "t06",
  }),
  tx({
    id: "t08",
    occurredOn: "2026-12-06",
    accountId: "caixa",
    direction: "in",
    amountCents: 7_000,
    categoryId: "cat-estorno",
    categoryName: "estorno",
    description: "Estorno pendente",
    isRefund: true,
    refundOfId: null,
  }),
  tx({
    id: "t09",
    occurredOn: "2026-12-16",
    accountId: "caixa",
    direction: "out",
    amountCents: 200_000,
    categoryId: "cat-reserva",
    categoryName: "reserva_investimento",
    description: "Aplicação CDB",
    transferId: "tr-apply",
  }),
  tx({
    id: "t10",
    occurredOn: "2026-12-16",
    accountId: "cdb",
    direction: "in",
    amountCents: 200_000,
    categoryId: "cat-reserva",
    categoryName: "reserva_investimento",
    description: "Aplicação CDB",
    transferId: "tr-apply",
  }),
  tx({
    id: "t11",
    occurredOn: "2026-12-18",
    accountId: "cdb",
    direction: "out",
    amountCents: 200_000,
    categoryId: "cat-reserva",
    categoryName: "reserva_investimento",
    description: "Resgate CDB",
    transferId: "tr-redeem",
  }),
  tx({
    id: "t12",
    occurredOn: "2026-12-18",
    accountId: "caixa",
    direction: "in",
    amountCents: 200_000,
    categoryId: "cat-reserva",
    categoryName: "reserva_investimento",
    description: "Resgate CDB",
    transferId: "tr-redeem",
  }),
  tx({
    id: "t13",
    occurredOn: "2026-12-18",
    accountId: "caixa",
    direction: "out",
    amountCents: 11_000,
    categoryId: "cat-animais",
    categoryName: "animais_galinheiro",
    description: "Jean Carlos Bandeira Brito",
  }),
  tx({
    id: "t14",
    occurredOn: "2026-11-01",
    accountId: "caixa",
    direction: "out",
    amountCents: 99_999,
    categoryId: "cat-comida",
    categoryName: "comida",
    description: "Compra fora do período",
  }),
];

function bill(overrides: Partial<Bill> & Pick<Bill, "id">): Bill {
  return {
    kind: "pagar",
    description: overrides.id,
    amountMinCents: 0,
    amountMaxCents: 0,
    precision: "exact",
    dueOn: null,
    status: "aberto",
    recurrence: "none",
    source: null,
    note: null,
    priority: 2,
    paidTransactionId: null,
    ...overrides,
  };
}

const BILLS: Bill[] = [
  bill({
    id: "comida-porco",
    description: "Carne de porco",
    amountMinCents: 20_000,
    amountMaxCents: 20_000,
    dueOn: "2026-12-19",
    priority: 1,
  }),
  bill({
    id: "comida-gado",
    description: "Carne de gado",
    amountMinCents: 20_000,
    amountMaxCents: 20_000,
    priority: 1,
  }),
  bill({
    id: "comida-base",
    description: "Arroz + flocão",
    amountMinCents: 6_000,
    amountMaxCents: 10_000,
    precision: "range",
    priority: 1,
  }),
  bill({
    id: "advogado-1600",
    description: "Advogado vencido",
    amountMinCents: 160_000,
    amountMaxCents: 160_000,
    dueOn: "2026-12-10",
  }),
  bill({
    id: "galinhas-jean",
    description: "3 galinhas + 1 galo",
    amountMinCents: 11_000,
    amountMaxCents: 11_000,
    dueOn: "2026-12-18",
    status: "pago",
    paidTransactionId: "t13",
  }),
  bill({
    id: "salario-31",
    kind: "receber",
    description: "Salário líquido 31/12",
    amountMinCents: 242_293,
    amountMaxCents: 242_293,
    dueOn: "2026-12-31",
    priority: 1,
  }),
];

function fixtureSource(overrides: Partial<ReadSource> = {}): ReadSource {
  return {
    accounts: async (ownerId) => {
      expect(ownerId).toBe(OWNER);
      return ACCOUNTS;
    },
    transactions: async () => TRANSACTIONS,
    bills: async () => BILLS,
    salary: async () => ({ date: "2026-12-31", netCents: 242_293 }),
    ...overrides,
  };
}

const tools = buildReadTools(fixtureSource(), { today: () => "2026-12-18" });

// ------------------------------------------------------------------- helpers

function textOf(result: CallToolResult): string {
  const first = result.content[0];
  if (first?.type !== "text") throw new Error("expected text content");
  return first.text;
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

async function callTool(
  definitions: readonly ToolDefinition[],
  name: string,
  input: unknown,
): Promise<{ result: CallToolResult; payload: Record<string, unknown> }> {
  const tool = definitions.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`tool not found: ${name}`);
  const result = await tool.handler(input, CONTEXT);
  return { result, payload: result.isError ? {} : payloadOf(result) };
}

// ------------------------------------------------------------------ registry

describe("MCP registry — TASK-3.3 read tools", () => {
  it("exposes the read tools (scope read) and registers write tools", () => {
    const READ_TOOLS = [
      "get_balance",
      "list_accounts",
      "list_transactions",
      "export_transactions",
      "get_realized",
      "get_forecast",
      "list_bills",
      "get_budget",
      "list_budgets",
      "list_transfers",
      "list_import_batches",
    ];
    const names = registeredToolNames();
    for (const name of READ_TOOLS) expect(names).toContain(name);
    // Scope `read` only sees the read tools; write tools never leak into it.
    expect(listToolsForScope("read").map((tool) => tool.name)).toEqual(READ_TOOLS);
    for (const tool of listToolsForScope("read")) {
      expect(tool.scope).toBe("read");
    }
    // write implies read: write tokens see the read tools + write tools.
    const writeNames = listToolsForScope("write").map((tool) => tool.name);
    for (const name of READ_TOOLS) expect(writeNames).toContain(name);
    for (const name of names.filter((toolName) => !READ_TOOLS.includes(toolName))) {
      expect(findTool(name)?.scope).toBe("write");
      expect(writeNames).toContain(name);
    }
  });

  it("publishes JSON Schemas (type object, no $schema) and pt-BR descriptions", () => {
    for (const name of registeredToolNames()) {
      const tool = findTool(name);
      if (!tool) throw new Error(`missing tool ${name}`);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.$schema).toBeUndefined();
      expect(tool.description.length).toBeGreaterThan(40);
      expect(typeof tool.inputSchema.properties).toBe("object");
    }
    expect(findTool("list_transactions")?.inputSchema.required).toEqual(["from", "to"]);
    expect(findTool("get_realized")?.inputSchema.required).toEqual(["from", "to"]);
    expect(Object.keys(findTool("get_balance")?.inputSchema.properties ?? {})).toEqual([
      "date",
    ]);
    expect(Object.keys(findTool("list_bills")?.inputSchema.properties ?? {})).toEqual([
      "status",
      "due_before",
    ]);
  });
});

// --------------------------------------------------------------- get_balance

describe("get_balance", () => {
  it("splits available (cash + bank + liquidity), cards and outside buckets", async () => {
    const { payload } = await callTool(tools, "get_balance", { date: "2026-12-18" });
    expect(payload.asOf).toBe("2026-12-18");
    expect(payload.availableCents).toBe(468_140);
    expect(payload.availableBrl).toBe("R$ 4.681,40");

    const components = payload.components as {
      accountId: string;
      balanceCents: number;
    }[];
    expect(components.map((line) => [line.accountId, line.balanceCents])).toEqual([
      ["caixa", 468_001],
      ["c6", 139],
      ["cdb", 0],
    ]);

    const cards = payload.cards as {
      accountId: string;
      balanceCents: number;
      countedInAvailable: boolean;
    }[];
    expect(cards.map((card) => card.accountId)).toEqual(["va", "pod", "vr"]);
    expect(cards.find((card) => card.accountId === "pod")?.balanceCents).toBe(2_681);
    expect(cards.every((card) => card.countedInAvailable === false)).toBe(true);

    const outside = payload.outside as {
      accountId: string;
      balanceCents: number;
      reason: string;
    }[];
    expect(
      outside.map((line) => [line.accountId, line.balanceCents, line.reason]),
    ).toEqual([["bloqueada", 50_000, "outside_balance"]]);
  });

  it("ignores transactions after the cutoff date", async () => {
    const { payload } = await callTool(tools, "get_balance", { date: "2026-12-15" });
    // caixa on 15/12 = 100000 + 500000 - 12000 - 5000 + 5000 - 20000 + 4000 + 7000
    // - 99999 (t14, 01/11) = 479001; CDB legs and galinhas are later.
    expect(payload.availableCents).toBe(479_001 + 139);
  });

  it("defaults the date to today (America/Sao_Paulo)", async () => {
    const { payload } = await callTool(tools, "get_balance", {});
    expect(payload.asOf).toBe("2026-12-18");
    expect(payload.availableCents).toBe(468_140);
  });

  it("returns structuredContent identical to the text payload", async () => {
    const { result, payload } = await callTool(tools, "get_balance", {
      date: "2026-12-18",
    });
    expect(result.structuredContent).toEqual(payload);
  });

  it("rejects an invalid ISO date and unknown parameters", async () => {
    const invalid = await callTool(tools, "get_balance", { date: "18/12/2026" });
    expect(invalid.result.isError).toBe(true);
    expect(textOf(invalid.result)).toContain("date");

    const extra = await callTool(tools, "get_balance", { date: "2026-12-18", foo: 1 });
    expect(extra.result.isError).toBe(true);
  });
});

// -------------------------------------------------------- list_transactions

describe("list_transactions", () => {
  const RANGE = { from: "2026-12-01", to: "2026-12-18" };

  it("returns the period inclusive, newest first, with names and cents", async () => {
    const { payload } = await callTool(tools, "list_transactions", RANGE);
    expect(payload.totalCount).toBe(13);
    expect(payload.count).toBe(13);
    expect(payload.hasMore).toBe(false);
    const rows = payload.transactions as {
      id: string;
      occurredOn: string;
      account: string;
      category: string | null;
      amountBrl: string;
    }[];
    expect(rows.map((row) => row.id).slice(0, 3)).toEqual(["t11", "t12", "t13"]);
    expect(rows.map((row) => row.id)).not.toContain("t14");
    expect(rows.find((row) => row.id === "t02")).toMatchObject({
      occurredOn: "2026-12-02",
      account: "Caixa",
      category: "comida",
      amountBrl: "R$ 120,00",
    });
  });

  it("filters by direction + account name and paginates with limit/hasMore", async () => {
    const { payload } = await callTool(tools, "list_transactions", {
      ...RANGE,
      direction: "out",
      account: "caixa",
      limit: 2,
    });
    expect(payload.totalCount).toBe(5);
    expect(payload.count).toBe(2);
    expect(payload.hasMore).toBe(true);
    const rows = payload.transactions as { id: string }[];
    expect(rows.map((row) => row.id)).toEqual(["t13", "t09"]);
  });

  it("filters by account id, category name and text query", async () => {
    const byAccountId = await callTool(tools, "list_transactions", {
      ...RANGE,
      account: "va",
    });
    expect(
      (byAccountId.payload.transactions as { id: string }[]).map((row) => row.id),
    ).toEqual(["t03"]);

    const byCategory = await callTool(tools, "list_transactions", {
      ...RANGE,
      category: "comida",
    });
    expect(
      (byCategory.payload.transactions as { id: string }[]).map((row) => row.id).sort(),
    ).toEqual(["t02", "t03"]);

    const byText = await callTool(tools, "list_transactions", {
      ...RANGE,
      q: "DROGASIL",
    });
    expect(
      (byText.payload.transactions as { id: string }[]).map((row) => row.id),
    ).toEqual(["t04"]);

    const byDescription = await callTool(tools, "list_transactions", {
      ...RANGE,
      q: "jean",
    });
    expect(
      (byDescription.payload.transactions as { id: string }[]).map((row) => row.id),
    ).toEqual(["t13"]);
  });

  it("orders date_asc, filters by bill_id and hides transfers with include_transfers=false", async () => {
    const asc = await callTool(tools, "list_transactions", {
      ...RANGE,
      order: "date_asc",
      limit: 3,
    });
    expect(asc.payload.order).toBe("date_asc");
    expect((asc.payload.transactions as { id: string }[]).map((row) => row.id)).toEqual([
      "t01",
      "t02",
      "t03",
    ]);

    // default order stays date_desc
    const desc = await callTool(tools, "list_transactions", RANGE);
    expect(desc.payload.order).toBe("date_desc");

    // bill_id → the transaction that paid the bill (galinhas-jean.paidTransactionId = t13)
    const byBill = await callTool(tools, "list_transactions", {
      ...RANGE,
      bill_id: "galinhas-jean",
    });
    expect(
      (byBill.payload.transactions as { id: string }[]).map((row) => row.id),
    ).toEqual(["t13"]);

    // unpaid bill → zero rows
    const unpaid = await callTool(tools, "list_transactions", {
      ...RANGE,
      bill_id: "comida-porco",
    });
    expect(unpaid.payload.totalCount).toBe(0);

    // unknown bill id → error (no silent empty)
    const unknown = await callTool(tools, "list_transactions", {
      ...RANGE,
      bill_id: "nao-existe",
    });
    expect(unknown.result.isError).toBe(true);

    // default includes the 4 transfer legs in the period (t09..t12)
    const withTransfers = await callTool(tools, "list_transactions", RANGE);
    expect(withTransfers.payload.totalCount).toBe(13);
    const noTransfers = await callTool(tools, "list_transactions", {
      ...RANGE,
      include_transfers: false,
    });
    expect(noTransfers.payload.totalCount).toBe(9);
    expect(
      (noTransfers.payload.transactions as { transferId: string | null }[]).every(
        (row) => row.transferId === null,
      ),
    ).toBe(true);
  });

  it("rejects missing period, reversed period and invalid direction", async () => {
    expect(
      (await callTool(tools, "list_transactions", { from: "2026-12-01" })).result.isError,
    ).toBe(true);
    expect(
      (
        await callTool(tools, "list_transactions", {
          from: "2026-12-18",
          to: "2026-12-01",
        })
      ).result.isError,
    ).toBe(true);
    expect(
      (await callTool(tools, "list_transactions", { ...RANGE, direction: "sideways" }))
        .result.isError,
    ).toBe(true);
  });
});

// ---------------------------------------------------- export_transactions

describe("export_transactions", () => {
  const RANGE = { from: "2026-12-01", to: "2026-12-18" };

  async function callExport(input: unknown) {
    const tool = tools.find((candidate) => candidate.name === "export_transactions");
    if (!tool) throw new Error("export_transactions not found");
    const result = await tool.handler(input, CONTEXT);
    const first = result.content[0];
    if (first?.type !== "text") throw new Error("expected text content");
    return { result, csv: first.text, payload: result.structuredContent ?? {} };
  }

  function csvLines(csv: string): string[] {
    return csv.trimEnd().split("\n");
  }

  it("returns pt-BR CSV with header + N lines matching list_transactions count", async () => {
    const listed = await callTool(tools, "list_transactions", { ...RANGE, limit: 500 });
    const { result, csv, payload } = await callExport(RANGE);
    expect(result.isError).toBeFalsy();

    const lines = csvLines(csv);
    expect(lines[0]).toBe(
      "Data;Direção;Conta;Categoria;Descrição;Detalhe;Valor (BRL);Valor (centavos);Estorno;Transferência;Origem;ID",
    );
    expect(lines.length - 1).toBe(listed.payload.totalCount);
    expect(payload.count).toBe(listed.payload.totalCount);
    expect(payload.filename).toBe("extrato-2026-12-01-a-2026-12-18.csv");
    expect(payload.delimiter).toBe(";");
    expect(payload.csv).toBe(csv);

    // date_desc default: first data row is on the newest day (2026-12-18, t11..t13)
    const firstRow = lines.at(1)?.split(";") ?? [];
    expect(firstRow[0]).toBe("2026-12-18");
    expect(firstRow[11]).toBe("t11");

    // t02: out 12000 on Caixa / comida → signed BRL and cents
    const t02 = lines.find((line) => line.endsWith(";t02"));
    expect(t02).toBe(
      "2026-12-02;Saída;Caixa;comida;Mercado;;-120,00;-12000;não;;csv_import;t02",
    );

    // t01: in 500000 → positive
    const t01 = lines.find((line) => line.endsWith(";t01"));
    expect(t01).toBe(
      "2026-12-01;Entrada;Caixa;salario_vale;Salário;;5000,00;500000;não;;csv_import;t01",
    );
  });

  it("applies the same filters/order as list_transactions", async () => {
    const filter = {
      ...RANGE,
      direction: "out" as const,
      account: "caixa",
      include_transfers: false,
    };
    const listed = await callTool(tools, "list_transactions", { ...filter, limit: 500 });
    const { csv, payload } = await callExport(filter);
    expect(payload.count).toBe(listed.payload.totalCount);
    expect(csvLines(csv).length - 1).toBe(listed.payload.totalCount);
    const ids = csvLines(csv)
      .slice(1)
      .map((line) => line.split(";").pop());
    expect(ids).toEqual(
      (listed.payload.transactions as { id: string }[]).map((row) => row.id),
    );

    const asc = await callExport({ ...RANGE, order: "date_asc" });
    expect(csvLines(asc.csv).at(1)?.split(";")[11]).toBe("t01");
  });

  it("does not truncate at 100/500 rows", async () => {
    const many: SourceTransaction[] = Array.from({ length: 600 }, (_, index) =>
      tx({
        id: `x${String(index + 1).padStart(3, "0")}`,
        occurredOn: "2026-12-10",
        accountId: "caixa",
        direction: "out",
        amountCents: 100 + index,
        description: `Linha ${index + 1}`,
      }),
    );
    const bigTools = buildReadTools(fixtureSource({ transactions: async () => many }), {
      today: () => "2026-12-18",
    });
    const tool = bigTools.find((candidate) => candidate.name === "export_transactions");
    if (!tool) throw new Error("export_transactions not found");
    const result = await tool.handler(RANGE, CONTEXT);
    const text = result.content[0];
    if (text?.type !== "text") throw new Error("expected text content");
    expect(csvLines(text.text).length - 1).toBe(600);
    expect(result.structuredContent?.count).toBe(600);
  });

  it("quotes fields with delimiter, quotes or newlines and rejects bad input", async () => {
    const weird: SourceTransaction[] = [
      tx({
        id: "w1",
        occurredOn: "2026-12-10",
        accountId: "caixa",
        direction: "out",
        amountCents: 1_234,
        description: 'Compra; "promo"',
        detail: "linha1\nlinha2",
      }),
    ];
    const weirdTools = buildReadTools(
      fixtureSource({ transactions: async () => weird }),
      { today: () => "2026-12-18" },
    );
    const tool = weirdTools.find((candidate) => candidate.name === "export_transactions");
    if (!tool) throw new Error("export_transactions not found");
    const result = await tool.handler(RANGE, CONTEXT);
    const text = result.content[0];
    if (text?.type !== "text") throw new Error("expected text content");
    expect(text.text).toContain('"Compra; ""promo"""');
    expect(text.text).toContain('"linha1\nlinha2"');

    const reversed = await tool.handler(
      { from: "2026-12-18", to: "2026-12-01" },
      CONTEXT,
    );
    expect(reversed.isError).toBe(true);
    const unknown = await tool.handler({ ...RANGE, bill_id: "nao-existe" }, CONTEXT);
    expect(unknown.isError).toBe(true);
  });
});

// --------------------------------------------------------------- get_realized

describe("get_realized", () => {
  const RANGE = { from: "2026-11-30", to: "2026-12-18" };

  it("excludes refunds and transfer legs, annuls fully refunded purchases and nets partial ones", async () => {
    const { payload } = await callTool(tools, "get_realized", RANGE);
    expect(payload.entriesCents).toBe(500_000);
    expect(payload.exitsCents).toBe(42_000);
    expect(payload.netCents).toBe(458_000);
    expect(payload.entriesBrl).toBe("R$ 5.000,00");
    expect(payload.exitsBrl).toBe("R$ 420,00");
    expect(payload.netBrl).toBe("R$ 4.580,00");
    expect(payload.consideredCount).toBe(5);
    expect(payload.grossCount).toBe(13);
    expect(payload.excluded).toEqual({
      transferLegsCount: 4,
      refundsCount: 3,
      refundsCents: 16_000,
      annulledPurchasesCount: 1,
      annulledPurchasesCents: 5_000,
    });
    expect(payload.refunds).toEqual({
      totalCents: 16_000,
      pairedCount: 2,
      pairedCents: 9_000,
      pendingCount: 1,
      pendingCents: 7_000,
      pendingIds: ["t08"],
    });
  });

  it("groups by category and by day using the domain's considered set", async () => {
    const { payload } = await callTool(tools, "get_realized", RANGE);
    expect(payload.byCategory).toEqual({
      entries: [{ category: "salario_vale", amountCents: 500_000 }],
      exits: [
        { category: "compras_marcelino", amountCents: 16_000 },
        { category: "comida", amountCents: 15_000 },
        { category: "animais_galinheiro", amountCents: 11_000 },
      ],
    });
    expect(payload.byDay).toEqual([
      { date: "2026-12-01", entriesCents: 500_000, exitsCents: 0, netCents: 500_000 },
      { date: "2026-12-02", entriesCents: 0, exitsCents: 15_000, netCents: -15_000 },
      { date: "2026-12-04", entriesCents: 0, exitsCents: 16_000, netCents: -16_000 },
      { date: "2026-12-18", entriesCents: 0, exitsCents: 11_000, netCents: -11_000 },
    ]);
  });

  it("rejects a reversed period", async () => {
    const { result } = await callTool(tools, "get_realized", {
      from: "2026-12-18",
      to: "2026-11-30",
    });
    expect(result.isError).toBe(true);
  });
});

// --------------------------------------------------------------- get_forecast

describe("get_forecast", () => {
  it("projects cash to 31/12 and keeps VA/POD cards in their own bucket", async () => {
    const { payload } = await callTool(tools, "get_forecast", {
      as_of: "2026-12-18",
      to: "2026-12-31",
    });
    expect(payload.asOfDate).toBe("2026-12-18");
    expect(payload.horizonDate).toBe("2026-12-31");
    expect(payload.disponivelHojeCents).toBe(468_140);
    // 468140 - 200 (porco) - 200 (gado) + 2422.93 (salário)
    expect(payload.dinheiroFinalCents).toBe(670_433);
    expect(payload.cartoes).toEqual({ va: 200_000, pod: 200_000 });
    expect(payload.totalCents).toBe(1_070_433);
    expect(payload.totalBrl).toBe("R$ 10.704,33");

    const linhas = payload.linhas as { date: string; itens: { id: string }[] }[];
    expect(linhas).toHaveLength(13);
    expect(linhas[0]?.date).toBe("2026-12-19");
    expect(linhas.at(-1)?.date).toBe("2026-12-31");
    expect(linhas[0]?.itens.map((item) => item.id)).toEqual(["comida-porco"]);
    expect(linhas.at(-1)?.itens.map((item) => item.id)).toEqual([
      "comida-gado",
      "salary",
    ]);
  });

  it("offers the scenarios that exist in bills (arroz −60/−100, advogado)", async () => {
    const { payload } = await callTool(tools, "get_forecast", {
      as_of: "2026-12-18",
      to: "2026-12-31",
    });
    const cenarios = payload.cenarios as {
      id: string;
      dinheiroFinalCents: number;
      totalCents: number;
      deltaCents: number;
    }[];
    expect(cenarios.map((scenario) => scenario.id)).toEqual([
      "arroz-60",
      "arroz-100",
      "advogado",
    ]);
    expect(cenarios.find((scenario) => scenario.id === "arroz-60")).toMatchObject({
      dinheiroFinalCents: 664_433,
      totalCents: 1_064_433,
      deltaCents: -6_000,
    });
    expect(cenarios.find((scenario) => scenario.id === "arroz-100")).toMatchObject({
      dinheiroFinalCents: 660_433,
      totalCents: 1_060_433,
      deltaCents: -10_000,
    });
    expect(cenarios.find((scenario) => scenario.id === "advogado")).toMatchObject({
      dinheiroFinalCents: 510_433,
      totalCents: 910_433,
      deltaCents: -160_000,
    });
  });

  it("defaults as_of to today and the horizon to 31/12 of that year", async () => {
    const { payload } = await callTool(tools, "get_forecast", {});
    expect(payload.asOfDate).toBe("2026-12-18");
    expect(payload.horizonDate).toBe("2026-12-31");
  });

  it("omits the salary when the source has none and reports a clear error on a bad horizon", async () => {
    const noSalaryTools = buildReadTools(fixtureSource({ salary: async () => null }), {
      today: () => "2026-12-18",
    });
    const noSalary = await callTool(noSalaryTools, "get_forecast", {});
    expect(noSalary.payload.dinheiroFinalCents).toBe(468_140 - 40_000);

    const badHorizon = await callTool(tools, "get_forecast", {
      as_of: "2026-12-18",
      to: "2026-12-01",
    });
    expect(badHorizon.result.isError).toBe(true);
    expect(textOf(badHorizon.result)).toContain("horizonDate");
  });
});

// ----------------------------------------------------------------- list_bills

describe("list_bills", () => {
  it("lists every bill ordered by due date (nulls last), priority and id", async () => {
    const { payload } = await callTool(tools, "list_bills", {});
    expect(payload.count).toBe(6);
    const bills = payload.bills as { id: string; status: string }[];
    expect(bills.map((item) => item.id)).toEqual([
      "advogado-1600",
      "galinhas-jean",
      "comida-porco",
      "salario-31",
      "comida-base",
      "comida-gado",
    ]);
  });

  it("filters by status", async () => {
    const open = await callTool(tools, "list_bills", { status: "aberto" });
    expect(open.payload.count).toBe(5);
    expect((open.payload.bills as { id: string }[]).map((item) => item.id)).toEqual([
      "advogado-1600",
      "comida-porco",
      "salario-31",
      "comida-base",
      "comida-gado",
    ]);

    const paid = await callTool(tools, "list_bills", { status: "pago" });
    expect((paid.payload.bills as { id: string }[]).map((item) => item.id)).toEqual([
      "galinhas-jean",
    ]);
  });

  it("filters by due_before (inclusive) and drops bills without a due date", async () => {
    const { payload } = await callTool(tools, "list_bills", { due_before: "2026-12-19" });
    expect(payload.count).toBe(3);
    expect((payload.bills as { id: string }[]).map((item) => item.id)).toEqual([
      "advogado-1600",
      "galinhas-jean",
      "comida-porco",
    ]);

    const combined = await callTool(tools, "list_bills", {
      status: "aberto",
      due_before: "2026-12-19",
    });
    expect((combined.payload.bills as { id: string }[]).map((item) => item.id)).toEqual([
      "advogado-1600",
      "comida-porco",
    ]);
  });

  it("rejects an unknown status", async () => {
    const { result } = await callTool(tools, "list_bills", { status: "quitado" });
    expect(result.isError).toBe(true);
  });
});

// -------------------------------------------------------------------- helpers

describe("tool helpers", () => {
  it("formats cents as pt-BR BRL without floating point", () => {
    expect(formatBrl(189_256)).toBe("R$ 1.892,56");
    expect(formatBrl(242_293)).toBe("R$ 2.422,93");
    expect(formatBrl(0)).toBe("R$ 0,00");
    expect(formatBrl(-6_000)).toBe("-R$ 60,00");
    expect(formatBrl(123_456_789)).toBe("R$ 1.234.567,89");
  });

  it("resolves today in America/Sao_Paulo", () => {
    expect(todaySaoPaulo(new Date("2026-12-19T02:30:00.000Z"))).toBe("2026-12-18");
    expect(todaySaoPaulo(new Date("2026-12-19T03:00:00.000Z"))).toBe("2026-12-19");
  });
});
