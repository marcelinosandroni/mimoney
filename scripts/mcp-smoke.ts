#!/usr/bin/env node
/**
 * TASK-3.4 — `pnpm mcp:smoke`: real end-to-end check of the MCP stdio server.
 *
 * Spawns `src/lib/mcp/stdio.ts` over stdio (same transport a local MCP client
 * uses) and runs:
 *   1. initialize (the SDK client handshake on connect)
 *   2. tools/list (expects the read tools, including get_balance)
 *   3. tools/call get_balance on 2026-12-18 -> expects 189256 cents (R$ 1.892,56)
 *
 * The bearer token is read from FINANCEIRO_MCP_TOKEN (fallback
 * MIMONEY_MCP_TOKEN) and passed to the child via env — never printed.
 * Exits 0 on success, 1 on any failure or mismatch.
 */

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const STDIO_ENTRY = resolve(ROOT, "src/lib/mcp/stdio.ts");
const EXPECTED_DATE = "2026-12-18";
const EXPECTED_AVAILABLE_CENTS = 189_256;

function fail(message: string): never {
  console.error(`smoke: FAIL — ${message}`);
  process.exit(1);
}

const token = (
  process.env.FINANCEIRO_MCP_TOKEN ??
  process.env.MIMONEY_MCP_TOKEN ??
  ""
).trim();
if (!token) {
  fail("FINANCEIRO_MCP_TOKEN (or MIMONEY_MCP_TOKEN) is not set");
}

interface BalancePayload {
  asOf?: string;
  availableCents?: number;
  availableBrl?: string;
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["--conditions=react-server", STDIO_ENTRY],
  cwd: ROOT,
  stderr: "inherit",
  env: { FINANCEIRO_MCP_TOKEN: token, MIMONEY_MCP_TOKEN: token },
});

const client = new Client({ name: "mimoney-smoke", version: "1.0.0" });

try {
  await client.connect(transport);
  const serverInfo = client.getServerVersion();
  console.log(
    `initialize: ok (server=${serverInfo?.name ?? "?"} ${serverInfo?.version ?? "?"})`,
  );

  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  console.log(`tools/list: ${names.length} tools [${names.join(", ")}]`);
  if (!names.includes("get_balance")) {
    fail("tools/list does not contain get_balance");
  }

  const result = await client.callTool({
    name: "get_balance",
    arguments: { date: EXPECTED_DATE },
  });
  if (result.isError) {
    fail(`get_balance returned isError: ${JSON.stringify(result.content)}`);
  }

  const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
  const textBlock = content.find(
    (block) => block.type === "text" && typeof block.text === "string",
  );
  const payload = (result.structuredContent ??
    (textBlock?.text ? JSON.parse(textBlock.text) : {})) as BalancePayload;

  console.log(
    `tools/call get_balance(date=${EXPECTED_DATE}): availableCents=${payload.availableCents} availableBrl=${payload.availableBrl}`,
  );

  if (payload.asOf !== EXPECTED_DATE) {
    fail(`expected asOf ${EXPECTED_DATE}, got ${String(payload.asOf)}`);
  }
  if (payload.availableCents !== EXPECTED_AVAILABLE_CENTS) {
    fail(
      `expected availableCents ${EXPECTED_AVAILABLE_CENTS}, got ${String(payload.availableCents)}`,
    );
  }

  console.log(
    `smoke: OK — get_balance ${payload.availableCents} (${payload.availableBrl}) on ${payload.asOf}`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  await client.close().catch(() => {});
}
