import { describe, expect, it } from "vitest";
import {
  buildToolCurl,
  buildToolsListCurl,
  HERMES_CONFIG_SNIPPET,
  MCP_DOCS_TOOLS,
  MCP_ENDPOINT_URL,
  MCP_READ_TOOL_COUNT,
  MCP_WRITE_TOOL_COUNT,
} from "@/app/config/_lib/mcp-docs";
import {
  parseAccountUpdateForm,
  parseCategoryToggleForm,
  parseTokenCreateForm,
  resolveConfigFlash,
} from "@/app/config/_lib/schema";

const EXPECTED_TOOLS = [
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
  "create_transaction",
  "update_transaction",
  "delete_transaction",
  "link_refund",
  "create_transfer",
  "upsert_bill",
  "mark_bill_paid",
  "delete_bill",
  "delete_transfer",
  "upsert_budget",
  "import_extrato",
  "compute_payroll",
  "upsert_account",
  "delete_account",
];

describe("/config MCP docs (TASK-6.4)", () => {
  it("lists the 25 tools (11 read + 14 write) with pt-BR descriptions", () => {
    expect(MCP_DOCS_TOOLS).toHaveLength(25);
    expect(MCP_DOCS_TOOLS.map((tool) => tool.name)).toEqual(EXPECTED_TOOLS);
    expect(new Set(MCP_DOCS_TOOLS.map((tool) => tool.name)).size).toBe(25);
    expect(MCP_READ_TOOL_COUNT).toBe(11);
    expect(MCP_WRITE_TOOL_COUNT).toBe(14);

    for (const tool of MCP_DOCS_TOOLS) {
      expect(tool.description.trim().length).toBeGreaterThan(20);
      expect(tool.description).toMatch(/[áéíóúâêôãõç]|ção|ões|uma|um |de |para /);
      expect(Object.keys(tool.exampleArgs).length).toBeGreaterThan(0);
    }
  });

  it("points to the production endpoint mimoney.marcelinosandroni.com — never mimoney.vercel.app", () => {
    expect(MCP_ENDPOINT_URL).toBe("https://mimoney.marcelinosandroni.com/api/mcp");

    const allCopy = [
      MCP_ENDPOINT_URL,
      HERMES_CONFIG_SNIPPET,
      buildToolsListCurl(),
      ...MCP_DOCS_TOOLS.map((tool) => buildToolCurl(tool)),
    ].join("\n");

    // Bare `mimoney.vercel.app` (a third-party domain) must never appear.
    expect(allCopy).not.toMatch(/(^|[^-\w])mimoney\.vercel\.app/);
    expect(allCopy).toContain("https://mimoney.marcelinosandroni.com/api/mcp");
  });

  it("builds curl examples for tools/list and every tool with Bearer + JSON-RPC", () => {
    const listCurl = buildToolsListCurl();
    expect(listCurl).toContain("Authorization: Bearer");
    expect(listCurl).toContain("Accept: application/json, text/event-stream");
    expect(listCurl).toContain('"method":"tools/list"');

    for (const tool of MCP_DOCS_TOOLS) {
      const curl = buildToolCurl(tool);
      expect(curl).toContain('"method":"tools/call"');
      expect(curl).toContain(`"name":"${tool.name}"`);
      expect(curl).toContain("https://mimoney.marcelinosandroni.com/api/mcp");
    }
  });

  it("write tools docs mention idempotency_key", () => {
    for (const tool of MCP_DOCS_TOOLS.filter((t) => t.scope === "write")) {
      expect(tool.exampleArgs).toHaveProperty("idempotency_key");
    }
  });
});

const UUID = "11111111-1111-4111-8111-111111111111";

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe("/config form parsing", () => {
  it("parses account updates (name trimmed, flags as booleans)", () => {
    const parsed = parseAccountUpdateForm(
      formData({
        id: UUID,
        name: "  Caixa  principal ",
        usable: "true",
        outside_balance: "false",
      }),
    );
    expect(parsed).toEqual({
      success: true,
      data: {
        id: UUID,
        name: "Caixa principal",
        usable: true,
        outsideBalance: false,
      },
    });
  });

  it("rejects an account update with invalid id or empty/overlong name", () => {
    expect(parseAccountUpdateForm(formData({ id: "x", name: "Caixa" })).success).toBe(
      false,
    );
    expect(parseAccountUpdateForm(formData({ id: UUID, name: "   " })).success).toBe(
      false,
    );
    expect(
      parseAccountUpdateForm(formData({ id: UUID, name: "x".repeat(61) })).success,
    ).toBe(false);
  });

  it("parses category toggles and rejects junk", () => {
    expect(parseCategoryToggleForm(formData({ id: UUID, isActive: "true" }))).toEqual({
      success: true,
      data: { id: UUID, isActive: true },
    });
    expect(parseCategoryToggleForm(formData({ id: UUID, isActive: "false" }))).toEqual({
      success: true,
      data: { id: UUID, isActive: false },
    });
    expect(
      parseCategoryToggleForm(formData({ id: UUID, isActive: "maybe" })).success,
    ).toBe(false);
  });

  it("only allows read/write scopes for tokens created in the UI", () => {
    expect(
      parseTokenCreateForm(formData({ name: "Hermes dev", scope: "write" })),
    ).toEqual({
      success: true,
      data: { name: "Hermes dev", scope: "write" },
    });

    const admin = parseTokenCreateForm(formData({ name: "Hermes dev", scope: "admin" }));
    expect(admin.success).toBe(false);
    if (!admin.success) expect(admin.fieldErrors).toHaveProperty("scope");

    const unnamed = parseTokenCreateForm(formData({ name: " ", scope: "read" }));
    expect(unnamed.success).toBe(false);
    if (!unnamed.success) expect(unnamed.fieldErrors).toHaveProperty("name");
  });

  it("resolves only known flash codes", () => {
    expect(resolveConfigFlash("token-revogado", undefined)).toEqual({
      tone: "ok",
      message: "Token revogado. A próxima chamada com ele recebe 401.",
    });
    expect(resolveConfigFlash(undefined, "conta-duplicada")).toEqual({
      tone: "error",
      message: "Já existe uma conta com esse nome.",
    });
    expect(resolveConfigFlash("desconhecido", "tambem-nao")).toBeNull();
    expect(resolveConfigFlash(undefined, undefined)).toBeNull();
  });
});
