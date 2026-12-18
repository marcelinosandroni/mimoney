#!/usr/bin/env node
/**
 * TASK-3.4 — MCP stdio entrypoint (`pnpm mcp`).
 *
 * Transport: `StdioServerTransport` from `@modelcontextprotocol/sdk` serving the
 * SAME registry/server factory used by `/api/mcp` (`createMcpServer` +
 * `lib/mcp/registry` + `lib/domain/*`). No business rule lives here.
 *
 * Auth: the bearer token comes from `FINANCEIRO_MCP_TOKEN` (fallback
 * `MIMONEY_MCP_TOKEN`) and is validated against `mcp_tokens` with the same
 * `authenticateBearer()` used by the HTTP route — hash lookup, revoked check,
 * `last_used_at` touch and `read` scope enforcement on `tools/list` and
 * `tools/call`. The clear token is never printed or logged.
 *
 * Node 22 runs this `.ts` file natively (type stripping); the loader hook below
 * only bridges the `@/*` path alias and extensionless relative imports from
 * `tsconfig.json`. `--conditions=react-server` (see package.json) resolves
 * `server-only` to its no-op build, since this is a server-side process.
 */

import { register } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC_DIR = resolve(fileURLToPath(new URL("../..", import.meta.url)));

// Local runs read Supabase credentials from .env.local; process env wins.
try {
  process.loadEnvFile(resolve(process.cwd(), ".env.local"));
} catch {
  // .env.local is optional (CI / MCP client config may inject env directly).
}

const resolverHook = `
import { statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve as resolvePath } from "node:path";

const SRC_DIR = ${JSON.stringify(SRC_DIR)};

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function pick(path) {
  if (isFile(path)) return path;
  for (const candidate of [path + ".ts", path + ".tsx", resolvePath(path, "index.ts")]) {
    if (isFile(candidate)) return candidate;
  }
  return path;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const target = pick(resolvePath(SRC_DIR, specifier.slice(2)));
    return nextResolve(pathToFileURL(target).href, context);
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL &&
    context.parentURL.startsWith("file:") &&
    !/\\.[a-z0-9]+$/i.test(specifier)
  ) {
    const base = fileURLToPath(new URL(specifier, context.parentURL));
    const target = pick(base);
    if (target !== base) {
      return nextResolve(pathToFileURL(target).href, context);
    }
  }
  return nextResolve(specifier, context);
}
`;

register(`data:text/javascript,${encodeURIComponent(resolverHook)}`);

const token = (
  process.env.FINANCEIRO_MCP_TOKEN ??
  process.env.MIMONEY_MCP_TOKEN ??
  ""
).trim();
if (!token) {
  console.error(
    "mcp stdio: set FINANCEIRO_MCP_TOKEN (or MIMONEY_MCP_TOKEN) to an active mcp_tokens token",
  );
  process.exit(1);
}

const [{ authenticateBearer }, { createMcpServer }, { StdioServerTransport }] =
  await Promise.all([
    import("./auth.ts"),
    import("./server.ts"),
    import("@modelcontextprotocol/sdk/server/stdio.js"),
  ]);

const auth = await authenticateBearer(
  new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  }),
);

if (!auth.ok) {
  console.error(
    auth.reason === "unavailable"
      ? "mcp stdio: token backend unavailable"
      : "mcp stdio: unauthorized (malformed, unknown or revoked token)",
  );
  process.exit(1);
}

const server = createMcpServer(auth.token);
await server.connect(new StdioServerTransport());
// stdout is reserved for JSON-RPC frames; diagnostics go to stderr only.
console.error(`mcp stdio: ready (scope=${auth.token.scope})`);
