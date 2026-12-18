/**
 * Builtin MCP tool registration (TASK-3.3).
 *
 * `registry.ts` calls `registerBuiltinTools()` once at module load. The
 * Supabase-backed source is imported lazily on the first tool call so the
 * registry stays importable in unit tests (no `server-only`/env at load).
 */

import { registerTool } from "../registry";
import { buildReadTools, type ReadSource } from "./read";

let realSource: ReadSource | null = null;

async function getSource(): Promise<ReadSource> {
  if (!realSource) {
    const mod = await import("./read-source");
    realSource = mod.createSupabaseReadSource();
  }
  return realSource;
}

const lazySource: ReadSource = {
  accounts: async (ownerId) => (await getSource()).accounts(ownerId),
  transactions: async (ownerId) => (await getSource()).transactions(ownerId),
  bills: async (ownerId) => (await getSource()).bills(ownerId),
  salary: async (ownerId) => (await getSource()).salary(ownerId),
};

/** Registers the 5 read tools (scope `read`). Idempotent only once per registry. */
export function registerBuiltinTools(): void {
  for (const tool of buildReadTools(lazySource)) {
    registerTool(tool);
  }
}
