/**
 * Builtin MCP tool registration (TASK-3.3).
 *
 * `registry.ts` calls `registerBuiltinTools()` once at module load. The
 * Supabase-backed source is imported lazily on the first tool call so the
 * registry stays importable in unit tests (no `server-only`/env at load).
 */

import { registerTool } from "../registry";
import { buildReadTools, type ReadSource } from "./read";
import {
  buildWriteTransactionTools,
  type TransactionWriteSource,
} from "./write-transactions";

let realSource: ReadSource | null = null;

async function getSource(): Promise<ReadSource> {
  if (!realSource) {
    const mod = await import("./read-source");
    realSource = mod.createSupabaseReadSource();
  }
  return realSource;
}

let realWriteSource: TransactionWriteSource | null = null;

async function getWriteSource(): Promise<TransactionWriteSource> {
  if (!realWriteSource) {
    const mod = await import("./write-transactions-source");
    realWriteSource = mod.createSupabaseTransactionWriteSource();
  }
  return realWriteSource;
}

const lazyWriteSource: TransactionWriteSource = {
  findAccount: async (ownerId, accountId) =>
    (await getWriteSource()).findAccount(ownerId, accountId),
  findCategory: async (ownerId, categoryId) =>
    (await getWriteSource()).findCategory(ownerId, categoryId),
  getTransaction: async (ownerId, id) =>
    (await getWriteSource()).getTransaction(ownerId, id),
  hasBillPaymentReference: async (ownerId, transactionId) =>
    (await getWriteSource()).hasBillPaymentReference(ownerId, transactionId),
  hasRefundDependents: async (ownerId, transactionId) =>
    (await getWriteSource()).hasRefundDependents(ownerId, transactionId),
  insertTransaction: async (ownerId, values) =>
    (await getWriteSource()).insertTransaction(ownerId, values),
  updateTransaction: async (ownerId, id, patch) =>
    (await getWriteSource()).updateTransaction(ownerId, id, patch),
  deleteTransaction: async (ownerId, id) =>
    (await getWriteSource()).deleteTransaction(ownerId, id),
  deleteTransfer: async (ownerId, transferId) =>
    (await getWriteSource()).deleteTransfer(ownerId, transferId),
};

const lazySource: ReadSource = {
  accounts: async (ownerId) => (await getSource()).accounts(ownerId),
  transactions: async (ownerId) => (await getSource()).transactions(ownerId),
  bills: async (ownerId) => (await getSource()).bills(ownerId),
  salary: async (ownerId) => (await getSource()).salary(ownerId),
};

/** Registers the read tools + transaction write tools (TASK-4.2). */
export function registerBuiltinTools(): void {
  for (const tool of buildReadTools(lazySource)) {
    registerTool(tool);
  }
  for (const tool of buildWriteTransactionTools(lazyWriteSource)) {
    registerTool(tool);
  }
}
