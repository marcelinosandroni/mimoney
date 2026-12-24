/**
 * MCP documentation shown on `/config` (TASK-6.4, plan §6).
 *
 * The 25 tools below are the live MCP surface (11 read + 14 write), including
 * the budget/finance CRUD, the account CRUD and `export_transactions` (CSV)
 * from MIMONEY-MCP-05. The list is
 * static on purpose: unit tests pin the tool names and the production URL.
 */

export const MCP_ENDPOINT_URL = "https://mimoney.marcelinosandroni.com/api/mcp";

export const MCP_TOKEN_PLACEHOLDER = "$MIMONEY_MCP_TOKEN";

export type McpDocScope = "read" | "write";

export interface McpDocTool {
  name: string;
  scope: McpDocScope;
  description: string;
  /** Example `arguments` object for `tools/call`. */
  exampleArgs: Record<string, unknown>;
}

const IDEMPOTENCY_EXAMPLE = "exemplo-0001";
const ACCOUNT_ID_EXAMPLE = "00000000-0000-4000-8000-000000000001";

export const MCP_DOCS_TOOLS: readonly McpDocTool[] = [
  {
    name: "get_balance",
    scope: "read",
    description:
      "Saldo disponível (caixa + C6 + liquidez diária), cartões separados e itens fora do caixa.",
    exampleArgs: { date: "2026-12-18" },
  },
  {
    name: "list_accounts",
    scope: "read",
    description:
      "Lista as contas com saldo atual em uma data (padrão hoje) pela regra do get_balance: bucket, kind, usable, abertura e movimentação.",
    exampleArgs: { date: "2026-12-18" },
  },
  {
    name: "list_transactions",
    scope: "read",
    description:
      "Lista lançamentos do livro-caixa, filtrando por período, conta, categoria, direção, busca e limite.",
    exampleArgs: {
      from: "2026-12-01",
      to: "2026-12-18",
      direction: "out",
      limit: 50,
    },
  },
  {
    name: "export_transactions",
    scope: "read",
    description:
      "Exporta os lançamentos do período em CSV pt-BR (ponto e vírgula, UTF-8) com os mesmos filtros do list_transactions — sem limite nem truncamento.",
    exampleArgs: {
      from: "2026-12-01",
      to: "2026-12-18",
      order: "date_asc",
    },
  },
  {
    name: "get_realized",
    scope: "read",
    description:
      "Realizado do período: entradas, saídas e sobra, por categoria e por dia — sem estornos nem transferências.",
    exampleArgs: { from: "2026-11-30", to: "2026-12-18" },
  },
  {
    name: "get_forecast",
    scope: "read",
    description:
      "Previsão de saldo acumulado até a data alvo, com contas e entradas previstas (salário + cartões).",
    exampleArgs: { to: "2026-12-31" },
  },
  {
    name: "list_bills",
    scope: "read",
    description: "Lista contas/dívidas com filtros de status e vencimento.",
    exampleArgs: { status: "aberto", due_before: "2026-12-31" },
  },
  {
    name: "get_budget",
    scope: "read",
    description:
      "Consulta um orçamento mensal por id ou por mês + categoria (null = geral), sempre do dono do token.",
    exampleArgs: { month: "2026-12", category_id: null },
  },
  {
    name: "list_budgets",
    scope: "read",
    description:
      "Lista os orçamentos mensais do dono, filtrando por mês e categoria (null = só o geral).",
    exampleArgs: { month: "2026-12" },
  },
  {
    name: "list_transfers",
    scope: "read",
    description:
      "Lista transferências do dono no período, com as duas pernas, contas de origem/destino e tipo.",
    exampleArgs: { from: "2026-12-01", to: "2026-12-31", limit: 50 },
  },
  {
    name: "list_import_batches",
    scope: "read",
    description:
      "Lista lotes de importação (caixa/alelo) com linhas, duplicatas, erros e status de conciliação.",
    exampleArgs: { kind: "caixa", limit: 20 },
  },
  {
    name: "create_transaction",
    scope: "write",
    description:
      "Cria um lançamento manual. Exige idempotency_key (retry não duplica) e aceita dry_run.",
    exampleArgs: {
      idempotency_key: IDEMPOTENCY_EXAMPLE,
      occurred_on: "2026-12-18",
      account_id: ACCOUNT_ID_EXAMPLE,
      direction: "out",
      amount_cents: 1234,
      description: "Compra de exemplo",
      dry_run: false,
    },
  },
  {
    name: "update_transaction",
    scope: "write",
    description:
      "Atualiza um lançamento existente. Exige idempotency_key e aceita dry_run; perna de transferência exige tratar o par.",
    exampleArgs: {
      idempotency_key: "exemplo-0002",
      id: "00000000-0000-4000-8000-000000000002",
      amount_cents: 1500,
      dry_run: true,
    },
  },
  {
    name: "delete_transaction",
    scope: "write",
    description:
      "Exclui um lançamento (perna de transferência apaga o par). Exige idempotency_key.",
    exampleArgs: {
      idempotency_key: "exemplo-0003",
      id: "00000000-0000-4000-8000-000000000002",
      dry_run: true,
    },
  },
  {
    name: "link_refund",
    scope: "write",
    description:
      "Pareia um estorno com a compra original para que o líquido conte nos dois lados do realizado.",
    exampleArgs: {
      idempotency_key: "exemplo-0004",
      refund_id: "00000000-0000-4000-8000-000000000003",
      purchase_id: "00000000-0000-4000-8000-000000000004",
    },
  },
  {
    name: "create_transfer",
    scope: "write",
    description:
      "Cria uma transferência interna em duas pernas atômicas entre contas distintas — neutra no realizado.",
    exampleArgs: {
      idempotency_key: "exemplo-0005",
      from_account_id: ACCOUNT_ID_EXAMPLE,
      to_account_id: "00000000-0000-4000-8000-000000000005",
      amount_cents: 200000,
      kind: "cdb_redeem",
      occurred_on: "2026-12-18",
    },
  },
  {
    name: "upsert_bill",
    scope: "write",
    description: "Cria ou atualiza uma conta/dívida.",
    exampleArgs: {
      idempotency_key: "exemplo-0006",
      id: "conta-exemplo",
      kind: "pagar",
      description: "Conta de exemplo",
      amount_min_cents: 10000,
      amount_max_cents: 10000,
      precision: "exact",
      due_on: "2026-12-31",
      status: "aberto",
    },
  },
  {
    name: "mark_bill_paid",
    scope: "write",
    description: "Marca uma conta como paga gerando a transação vinculada (idempotente).",
    exampleArgs: {
      idempotency_key: "exemplo-0007",
      bill_id: "conta-exemplo",
      paid_on: "2026-12-18",
    },
  },
  {
    name: "delete_bill",
    scope: "write",
    description:
      "Exclui uma conta/dívida não paga; recusa conta paga com lançamento vinculado e aceita dry_run.",
    exampleArgs: {
      idempotency_key: "exemplo-0010",
      bill_id: "conta-exemplo",
      dry_run: true,
    },
  },
  {
    name: "delete_transfer",
    scope: "write",
    description:
      "Exclui a transferência e as duas pernas do livro-caixa de forma atômica, devolvendo o saldo.",
    exampleArgs: {
      idempotency_key: "exemplo-0011",
      transfer_id: "00000000-0000-4000-8000-000000000006",
      dry_run: true,
    },
  },
  {
    name: "upsert_budget",
    scope: "write",
    description:
      "Cria ou atualiza um orçamento mensal por mês + categoria (null = geral), sem duplicar a chave.",
    exampleArgs: {
      idempotency_key: "exemplo-0012",
      category_id: null,
      month: "2026-12",
      amount_cents: 150000,
      note: "Orçamento geral",
    },
  },
  {
    name: "import_extrato",
    scope: "write",
    description:
      "Importa extrato CSV (kind: caixa|alelo, csv_base64) com dedupe por hash; dry_run devolve só a prévia.",
    exampleArgs: {
      idempotency_key: "exemplo-0008",
      kind: "caixa",
      csv_base64: "ZGF0YSxlc3RhYmVsaWNpbWVudG8s...",
      dry_run: true,
    },
  },
  {
    name: "compute_payroll",
    scope: "write",
    description:
      "Calcula o salário líquido (INSS, IRRF, dependentes, saúde e dental) sem persistir.",
    exampleArgs: {
      idempotency_key: "exemplo-0009",
      bruto: 950000,
      vale: 380000,
      dependentes: 2,
      saude: 94000,
      dental: 2121,
    },
  },
  {
    name: "upsert_account",
    scope: "write",
    description:
      "Cria (sem id) ou edita (com id) uma conta: name único, kind cash|bank|liquidity, usable, outside_balance e opening_cents.",
    exampleArgs: {
      idempotency_key: "exemplo-0010",
      name: "Caixa principal",
      kind: "cash",
      usable: true,
      outside_balance: false,
      opening_cents: 50000,
      dry_run: false,
    },
  },
  {
    name: "delete_account",
    scope: "write",
    description:
      "Exclui uma conta vazia; recusa com erro de domínio se houver lançamentos ou transferências vinculadas.",
    exampleArgs: {
      idempotency_key: "exemplo-0011",
      account_id: ACCOUNT_ID_EXAMPLE,
      dry_run: true,
    },
  },
] as const;

export const MCP_READ_TOOL_COUNT = MCP_DOCS_TOOLS.filter(
  (tool) => tool.scope === "read",
).length;
export const MCP_WRITE_TOOL_COUNT = MCP_DOCS_TOOLS.filter(
  (tool) => tool.scope === "write",
).length;

function curlHead(label: string): string {
  return [
    `# ${label}`,
    `curl -s "${MCP_ENDPOINT_URL}" \\`,
    `  -H "Authorization: Bearer ${MCP_TOKEN_PLACEHOLDER}" \\`,
    '  -H "Content-Type: application/json" \\',
    '  -H "Accept: application/json, text/event-stream" \\',
    "  -d '",
  ].join("\n");
}

/** `tools/list` example — shows the tools allowed for the token scope. */
export function buildToolsListCurl(): string {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  return `${curlHead("Lista as tools permitidas para o escopo do token")}${body}'`;
}

/** `tools/call` example for one tool, with its example arguments. */
export function buildToolCurl(tool: McpDocTool): string {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool.name, arguments: tool.exampleArgs },
  });
  return `${curlHead(`Chama ${tool.name}`)}${body}'`;
}

/** `/config` docs snippet for the Hermes client (stdio/SSE clients no; HTTP). */
export const HERMES_CONFIG_SNIPPET = `mcp_servers:
  mimoney:
    url: "${MCP_ENDPOINT_URL}"
    headers:
      Authorization: "Bearer \${env:MIMONEY_MCP_TOKEN}"
    timeout: 60`;
