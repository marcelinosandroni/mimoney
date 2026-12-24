/**
 * Builtin MCP tool registration (TASK-3.3).
 *
 * `registry.ts` calls `registerBuiltinTools()` once at module load. The
 * Supabase-backed source is imported lazily on the first tool call so the
 * registry stays importable in unit tests (no `server-only`/env at load).
 */

import { registerTool } from "../registry";
import {
  type BudgetSource,
  buildBudgetReadTools,
  buildBudgetWriteTools,
} from "./budgets";
import { buildImportBatchTools, type ImportBatchSource } from "./import-batches";
import { buildReadTools, type ReadSource } from "./read";
import { buildTransferTools, type TransferManageSource } from "./transfers";
import { type AccountWriteSource, buildWriteAccountTools } from "./write-accounts";
import { type BillWriteSource, buildWriteBillTools } from "./write-bills";
import { buildWriteImportTools, type ImportWriteSource } from "./write-import";
import {
  buildWriteTransactionTools,
  type TransactionWriteSource,
} from "./write-transactions";
import { buildWriteTransferTools, type TransferWriteSource } from "./write-transfers";

let realBudgetSource: BudgetSource | null = null;

async function getBudgetSource(): Promise<BudgetSource> {
  if (!realBudgetSource) {
    const mod = await import("./budgets-source");
    realBudgetSource = mod.createSupabaseBudgetSource();
  }
  return realBudgetSource;
}

const lazyBudgetSource: BudgetSource = {
  listBudgets: async (ownerId, filter) =>
    (await getBudgetSource()).listBudgets(ownerId, filter),
  getBudget: async (ownerId, id) => (await getBudgetSource()).getBudget(ownerId, id),
  findBudget: async (ownerId, categoryId, month) =>
    (await getBudgetSource()).findBudget(ownerId, categoryId, month),
  findCategory: async (ownerId, categoryId) =>
    (await getBudgetSource()).findCategory(ownerId, categoryId),
  insertBudget: async (ownerId, values) =>
    (await getBudgetSource()).insertBudget(ownerId, values),
  updateBudget: async (ownerId, id, values) =>
    (await getBudgetSource()).updateBudget(ownerId, id, values),
};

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

let realTransferWriteSource: TransferWriteSource | null = null;

async function getTransferWriteSource(): Promise<TransferWriteSource> {
  if (!realTransferWriteSource) {
    const mod = await import("./write-transfers-source");
    realTransferWriteSource = mod.createSupabaseTransferWriteSource();
  }
  return realTransferWriteSource;
}

const lazyTransferWriteSource: TransferWriteSource = {
  findAccount: async (ownerId, accountId) =>
    (await getTransferWriteSource()).findAccount(ownerId, accountId),
  createTransfer: async (ownerId, pair) =>
    (await getTransferWriteSource()).createTransfer(ownerId, pair),
};

let realBillWriteSource: BillWriteSource | null = null;

async function getBillWriteSource(): Promise<BillWriteSource> {
  if (!realBillWriteSource) {
    const mod = await import("./write-bills-source");
    realBillWriteSource = mod.createSupabaseBillWriteSource();
  }
  return realBillWriteSource;
}

const lazyBillWriteSource: BillWriteSource = {
  accounts: async (ownerId) => (await getBillWriteSource()).accounts(ownerId),
  getBill: async (ownerId, billId) =>
    (await getBillWriteSource()).getBill(ownerId, billId),
  insertBill: async (ownerId, bill) =>
    (await getBillWriteSource()).insertBill(ownerId, bill),
  updateBill: async (ownerId, bill) =>
    (await getBillWriteSource()).updateBill(ownerId, bill),
  insertBillIfAbsent: async (ownerId, bill) =>
    (await getBillWriteSource()).insertBillIfAbsent(ownerId, bill),
  getTransactions: async (ownerId) =>
    (await getBillWriteSource()).getTransactions(ownerId),
  insertTransactionIdempotent: async (ownerId, transaction) =>
    (await getBillWriteSource()).insertTransactionIdempotent(ownerId, transaction),
  deleteTransaction: async (ownerId, transactionId) =>
    (await getBillWriteSource()).deleteTransaction(ownerId, transactionId),
  linkBillPayment: async (ownerId, billId, status, transactionId) =>
    (await getBillWriteSource()).linkBillPayment(ownerId, billId, status, transactionId),
  linkRefund: async (ownerId, refundId, purchaseId) =>
    (await getBillWriteSource()).linkRefund(ownerId, refundId, purchaseId),
  deleteBill: async (ownerId, billId) =>
    (await getBillWriteSource()).deleteBill(ownerId, billId),
};

let realTransferManageSource: TransferManageSource | null = null;

async function getTransferManageSource(): Promise<TransferManageSource> {
  if (!realTransferManageSource) {
    const mod = await import("./transfers-source");
    realTransferManageSource = mod.createSupabaseTransferManageSource();
  }
  return realTransferManageSource;
}

const lazyTransferManageSource: TransferManageSource = {
  listTransfers: async (ownerId) =>
    (await getTransferManageSource()).listTransfers(ownerId),
  getTransfer: async (ownerId, transferId) =>
    (await getTransferManageSource()).getTransfer(ownerId, transferId),
  deleteTransfer: async (ownerId, transferId) =>
    (await getTransferManageSource()).deleteTransfer(ownerId, transferId),
};

let realImportBatchSource: ImportBatchSource | null = null;

async function getImportBatchSource(): Promise<ImportBatchSource> {
  if (!realImportBatchSource) {
    const mod = await import("./import-batches-source");
    realImportBatchSource = mod.createSupabaseImportBatchSource();
  }
  return realImportBatchSource;
}

const lazyImportBatchSource: ImportBatchSource = {
  listImportBatches: async (ownerId) =>
    (await getImportBatchSource()).listImportBatches(ownerId),
};

let realImportWriteSource: ImportWriteSource | null = null;

async function getImportWriteSource(): Promise<ImportWriteSource> {
  if (!realImportWriteSource) {
    const mod = await import("./write-import-source");
    realImportWriteSource = mod.createSupabaseImportWriteSource();
  }
  return realImportWriteSource;
}

const lazyImportWriteSource: ImportWriteSource = {
  preview: async (ownerId, input) =>
    (await getImportWriteSource()).preview(ownerId, input),
  run: async (ownerId, input) => (await getImportWriteSource()).run(ownerId, input),
};

let realAccountWriteSource: AccountWriteSource | null = null;

async function getAccountWriteSource(): Promise<AccountWriteSource> {
  if (!realAccountWriteSource) {
    const mod = await import("./write-accounts-source");
    realAccountWriteSource = mod.createSupabaseAccountWriteSource();
  }
  return realAccountWriteSource;
}

const lazyAccountWriteSource: AccountWriteSource = {
  accounts: async (ownerId) => (await getAccountWriteSource()).accounts(ownerId),
  getAccount: async (ownerId, accountId) =>
    (await getAccountWriteSource()).getAccount(ownerId, accountId),
  insertAccount: async (ownerId, account) =>
    (await getAccountWriteSource()).insertAccount(ownerId, account),
  updateAccount: async (ownerId, account) =>
    (await getAccountWriteSource()).updateAccount(ownerId, account),
  countLinked: async (ownerId, accountId) =>
    (await getAccountWriteSource()).countLinked(ownerId, accountId),
  deleteAccount: async (ownerId, accountId) =>
    (await getAccountWriteSource()).deleteAccount(ownerId, accountId),
};

const lazySource: ReadSource = {
  accounts: async (ownerId) => (await getSource()).accounts(ownerId),
  transactions: async (ownerId) => (await getSource()).transactions(ownerId),
  bills: async (ownerId) => (await getSource()).bills(ownerId),
  salary: async (ownerId) => (await getSource()).salary(ownerId),
};

/** Registers the read tools + budget tools (MCP-03) + transaction write tools (TASK-4.2) + bill/refund write tools (TASK-4.3) + create_transfer (TASK-4.4) + import/payroll (TASK-4.5) + transfer/import-batch CRUD (MIMONEY-MCP-04). */
export function registerBuiltinTools(): void {
  for (const tool of buildReadTools(lazySource)) {
    registerTool(tool);
  }
  for (const tool of buildBudgetReadTools(lazyBudgetSource)) {
    registerTool(tool);
  }
  for (const tool of buildBudgetWriteTools(lazyBudgetSource)) {
    registerTool(tool);
  }
  for (const tool of buildWriteAccountTools(lazyAccountWriteSource)) {
    registerTool(tool);
  }
  for (const tool of buildWriteTransactionTools(lazyWriteSource)) {
    registerTool(tool);
  }
  for (const tool of buildWriteBillTools(lazyBillWriteSource)) {
    registerTool(tool);
  }
  for (const tool of buildWriteTransferTools(lazyTransferWriteSource)) {
    registerTool(tool);
  }
  for (const tool of buildTransferTools(lazyTransferManageSource)) {
    registerTool(tool);
  }
  for (const tool of buildWriteImportTools(lazyImportWriteSource)) {
    registerTool(tool);
  }
  for (const tool of buildImportBatchTools(lazyImportBatchSource)) {
    registerTool(tool);
  }
}
