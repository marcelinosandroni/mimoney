import "server-only";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveBillPayment } from "@/app/contas/_lib/pay";
import { Bill } from "@/lib/domain/schemas";
import type { AgentToolOutcome } from "../domain/agent";
import {
  ASSISTANT_TOOL_SPECS,
  amountFromArgs,
  parseBrlAmountToCents,
  parseToolCallArguments,
  resolveDateExpression,
  resolveMonthExpression,
} from "../domain/tools";

/**
 * Write-capable assistant tools backed by the signed-in user's Supabase
 * session client (cookie auth -> RLS `owner_id = auth.uid()`). Never uses the
 * service role: every query runs as the user, filters by `owner_id` and lets
 * the database enforce isolation.
 */

type BillKind = "pagar" | "receber";
type BillStatus =
  | "aberto"
  | "pago"
  | "recebido"
  | "condicional"
  | "retido"
  | "zerado"
  | "a_renegociar";
type BillPrecision = "exact" | "estimate" | "range";
type BillRecurrence = "monthly" | "none";
type Direction = "in" | "out";
type AccountKind = "cash" | "bank" | "liquidity" | "card";

interface AccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  institution: string | null;
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number;
  is_active: boolean;
  note: string | null;
}

interface CategoryRow {
  id: string;
  name: string;
  direction: Direction;
  color: string | null;
  is_active: boolean;
}

interface TransactionRow {
  id: string;
  occurred_on: string;
  account_id: string;
  direction: Direction;
  amount_cents: number;
  category_id: string | null;
  description: string;
  detail: string | null;
  source: string;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
  external_hash: string | null;
}

interface BillRow {
  id: string;
  kind: BillKind;
  description: string;
  amount_min_cents: number;
  amount_max_cents: number;
  precision: BillPrecision;
  due_on: string | null;
  status: BillStatus;
  recurrence: BillRecurrence;
  source: string | null;
  note: string | null;
  priority: number;
  paid_transaction_id: string | null;
}

interface BudgetRow {
  id: string;
  category_id: string | null;
  month: string;
  amount_cents: number;
  note: string | null;
}

export interface ToolContext {
  supabase: SupabaseClient;
  ownerId: string;
  today: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOL_NAMES = new Set(ASSISTANT_TOOL_SPECS.map((spec) => spec.function.name));

const ACCOUNT_COLS =
  "id, name, kind, institution, usable, outside_balance, opening_cents, is_active, note";
const CATEGORY_COLS = "id, name, direction, color, is_active";
const TRANSACTION_COLS =
  "id, occurred_on, account_id, direction, amount_cents, category_id, description, detail, source, is_refund, refund_of_id, transfer_id, external_hash";
const BILL_COLS =
  "id, kind, description, amount_min_cents, amount_max_cents, precision, due_on, status, recurrence, source, note, priority, paid_transaction_id";
const BUDGET_COLS = "id, category_id, month, amount_cents, note";

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function formatBrl(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  const reais = Math.floor(safe / 100);
  const centavos = String(safe % 100).padStart(2, "0");
  return `R$ ${reais.toLocaleString("pt-BR")},${centavos}`;
}

function directionLabel(direction: Direction): string {
  return direction === "in" ? "entrada/receita" : "saída/despesa";
}

function kindLabel(kind: BillKind): string {
  return kind === "pagar" ? "a pagar" : "a receber";
}

function errorOutcome(message: string): AgentToolOutcome {
  return { ok: false, summary: message, error: message };
}

function dbError(
  action: string,
  error: { code?: string | null; message?: string | null } | null,
): string {
  const code = error?.code ?? "";
  if (code === "23505") return `Já existe um registro com esses dados ao ${action}.`;
  if (code === "23503") return `Conta ou categoria inválida ao ${action}.`;
  if (code === "23514") return `Os dados não respeitam as regras ao ${action}.`;
  if (code === "42501" || code.startsWith("PGRST30"))
    return `Sem permissão para ${action}.`;
  if (code === "42P01" || code === "PGRST205" || code === "PGRST204") {
    return `Recurso indisponível no banco ao ${action} (migração pendente?).`;
  }
  if (code === "22P02") return `Identificador inválido ao ${action}.`;
  return `Não foi possível ${action}${code ? ` (código ${code})` : ""}.`;
}

function isUuid(value: string | undefined | null): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

interface NamedRow {
  id: string;
  name: string;
}

function pickByName<T extends NamedRow>(
  rows: readonly T[],
  query: string,
): { match: T | null; candidates: T[] } {
  const q = normalizeText(query);
  if (q.length === 0) return { match: null, candidates: [] };
  const exact = rows.filter((row) => normalizeText(row.name) === q);
  if (exact.length === 1) return { match: exact[0] ?? null, candidates: exact };
  if (exact.length > 1) return { match: null, candidates: exact };
  const partial = rows.filter((row) => {
    const name = normalizeText(row.name);
    return name.includes(q) || q.includes(name);
  });
  if (partial.length === 1) return { match: partial[0] ?? null, candidates: partial };
  return { match: null, candidates: partial };
}

function listNames(rows: readonly NamedRow[], limit = 12): string {
  const names = rows.slice(0, limit).map((row) => row.name);
  return names.length > 0 ? names.join(", ") : "nenhuma";
}

// ---------------------------------------------------------------- fetchers

async function fetchAccounts(ctx: ToolContext): Promise<AccountRow[]> {
  const { data, error } = await ctx.supabase
    .from("accounts")
    .select(ACCOUNT_COLS)
    .eq("owner_id", ctx.ownerId)
    .order("name", { ascending: true });
  if (error) return [];
  return (data ?? []) as AccountRow[];
}

async function fetchCategories(ctx: ToolContext): Promise<CategoryRow[]> {
  const { data, error } = await ctx.supabase
    .from("categories")
    .select(CATEGORY_COLS)
    .eq("owner_id", ctx.ownerId)
    .order("name", { ascending: true });
  if (error) return [];
  return (data ?? []) as CategoryRow[];
}

async function fetchBills(ctx: ToolContext): Promise<BillRow[]> {
  const { data, error } = await ctx.supabase
    .from("bills")
    .select(BILL_COLS)
    .eq("owner_id", ctx.ownerId)
    .order("due_on", { ascending: true, nullsFirst: false });
  if (error) return [];
  return (data ?? []) as BillRow[];
}

async function fetchRecentTransactions(
  ctx: ToolContext,
  limit = 500,
): Promise<TransactionRow[]> {
  const { data, error } = await ctx.supabase
    .from("transactions")
    .select(TRANSACTION_COLS)
    .eq("owner_id", ctx.ownerId)
    .order("occurred_on", { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data ?? []) as TransactionRow[];
}

// ---------------------------------------------------------------- mapping

function accountView(row: AccountRow) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    opening_cents: Number(row.opening_cents),
    is_active: row.is_active,
    usable: row.usable,
    outside_balance: row.outside_balance,
    institution: row.institution,
  };
}

function categoryView(row: CategoryRow) {
  return {
    id: row.id,
    name: row.name,
    direction: row.direction,
    is_active: row.is_active,
  };
}

function billView(row: BillRow) {
  return {
    id: row.id,
    kind: row.kind,
    description: row.description,
    amount_cents: Number(row.amount_min_cents),
    amount_min_cents: Number(row.amount_min_cents),
    amount_max_cents: Number(row.amount_max_cents),
    precision: row.precision,
    due_on: row.due_on,
    status: row.status,
    recurrence: row.recurrence,
    priority: row.priority,
    note: row.note,
    paid_transaction_id: row.paid_transaction_id,
  };
}

function budgetView(row: BudgetRow, categoryName: string | null) {
  return {
    id: row.id,
    category_id: row.category_id,
    category_name: categoryName,
    month: row.month,
    amount_cents: Number(row.amount_cents),
    note: row.note,
  };
}

function rowToBill(row: BillRow): Bill | null {
  const parsed = Bill.safeParse({
    id: row.id,
    kind: row.kind,
    description: row.description,
    amountMinCents: Number(row.amount_min_cents),
    amountMaxCents: Number(row.amount_max_cents),
    precision: row.precision,
    dueOn: row.due_on,
    status: row.status,
    recurrence: row.recurrence,
    source: row.source,
    note: row.note,
    priority: row.priority,
    paidTransactionId: row.paid_transaction_id,
  });
  return parsed.success ? parsed.data : null;
}

// --------------------------------------------------------------- resolvers

type AccountResolution = { ok: true; account: AccountRow } | { ok: false; error: string };

async function resolveAccount(
  ctx: ToolContext,
  args: { account?: string | undefined; account_id?: string | undefined },
  options: { allowInactive?: boolean } = {},
): Promise<AccountResolution> {
  const accounts = await fetchAccounts(ctx);
  const active = accounts.filter((account) => account.is_active);
  const pool = options.allowInactive ? accounts : active;

  const ref = (args.account_id ?? args.account ?? "").trim();
  if (ref.length > 0) {
    const byId = isUuid(ref) ? accounts.find((account) => account.id === ref) : undefined;
    const picked = byId ? null : pickByName(pool, ref);
    const match = byId ?? picked?.match ?? null;
    if (!match) {
      const candidates = picked?.candidates ?? [];
      if (candidates.length > 1) {
        return {
          ok: false,
          error: `Mais de uma conta corresponde a "${ref}": ${listNames(candidates)}. Qual delas?`,
        };
      }
      return {
        ok: false,
        error: `Conta "${ref}" não encontrada. Contas disponíveis: ${listNames(active)}.`,
      };
    }
    if (!match.is_active && !options.allowInactive) {
      return { ok: false, error: `A conta "${match.name}" está inativa.` };
    }
    return { ok: true, account: match };
  }

  const preferred = active.filter(
    (account) => account.usable && !account.outside_balance && account.kind !== "card",
  );
  if (preferred.length === 1) return { ok: true, account: preferred[0] as AccountRow };
  if (active.length === 1) return { ok: true, account: active[0] as AccountRow };

  return {
    ok: false,
    error: `Informe a conta (account) para este lançamento. Contas disponíveis: ${listNames(active)}.`,
  };
}

async function resolveCategoryForWrite(
  ctx: ToolContext,
  args: { category?: string | undefined; category_id?: string | undefined },
  direction: Direction,
  options: { create?: boolean } = {},
): Promise<
  | { ok: true; category: CategoryRow | null; created: boolean }
  | { ok: false; error: string }
> {
  const ref = (args.category_id ?? args.category ?? "").trim();
  if (ref.length === 0) return { ok: true, category: null, created: false };

  const categories = await fetchCategories(ctx);
  if (isUuid(ref)) {
    const byId = categories.find((category) => category.id === ref);
    if (byId) {
      if (byId.direction !== direction) {
        return {
          ok: false,
          error: `A categoria "${byId.name}" é de ${directionLabel(byId.direction)} e não pode ser usada em ${directionLabel(direction)}.`,
        };
      }
      return { ok: true, category: byId, created: false };
    }
  }

  const sameDirection = categories.filter((category) => category.direction === direction);
  const picked = pickByName(sameDirection, ref);
  if (picked.match) return { ok: true, category: picked.match, created: false };
  if (picked.candidates.length > 1) {
    return {
      ok: false,
      error: `Mais de uma categoria corresponde a "${ref}": ${listNames(picked.candidates)}. Qual delas?`,
    };
  }

  const opposite = pickByName(
    categories.filter((category) => category.direction !== direction),
    ref,
  );
  if (opposite.match) {
    return {
      ok: false,
      error: `A categoria "${opposite.match.name}" é de ${directionLabel(opposite.match.direction)}; informe uma categoria de ${directionLabel(direction)} ou crie outra.`,
    };
  }

  if (!options.create) {
    return {
      ok: false,
      error: `Categoria "${ref}" não encontrada (${directionLabel(direction)}). Categorias: ${listNames(sameDirection)}.`,
    };
  }

  const name = ref.slice(0, 120);
  const { data, error } = await ctx.supabase
    .from("categories")
    .insert({ name, direction })
    .select(CATEGORY_COLS)
    .single<CategoryRow>();
  if (error) {
    if (error.code === "23505") {
      const existing = pickByName(
        (await fetchCategories(ctx)).filter(
          (category) => category.direction === direction,
        ),
        name,
      );
      if (existing.match) return { ok: true, category: existing.match, created: false };
    }
    return { ok: false, error: dbError(`criar a categoria "${name}"`, error) };
  }
  return { ok: true, category: data, created: true };
}

async function findTransaction(
  ctx: ToolContext,
  args: { id?: string | undefined; search?: string | undefined },
): Promise<{ ok: true; tx: TransactionRow } | { ok: false; error: string }> {
  const rows = await fetchRecentTransactions(ctx);
  const id = (args.id ?? "").trim();
  if (id.length > 0) {
    const byId = isUuid(id) ? rows.find((row) => row.id === id) : undefined;
    if (byId) return { ok: true, tx: byId };
    if (!args.search) {
      const bySearch = pickByName(
        rows.map((row) => ({ ...row, name: row.description })),
        id,
      );
      if (bySearch.match) return { ok: true, tx: bySearch.match };
      if (bySearch.candidates.length > 1) {
        return {
          ok: false,
          error: `Mais de um lançamento corresponde a "${id}": ${bySearch.candidates
            .slice(0, 8)
            .map(
              (row) =>
                `"${row.description}" ${formatBrl(Number(row.amount_cents))} (${row.occurred_on}, id ${row.id})`,
            )
            .join("; ")}. Informe o id.`,
        };
      }
    }
    return { ok: false, error: `Lançamento "${id}" não encontrado.` };
  }

  const search = (args.search ?? "").trim();
  if (search.length === 0)
    return { ok: false, error: "Informe o id ou a descrição (search) do lançamento." };

  const named = rows.map((row) => ({ ...row, name: row.description }));
  const picked = pickByName(named, search);
  if (picked.match) return { ok: true, tx: picked.match };
  if (picked.candidates.length > 1) {
    return {
      ok: false,
      error: `Mais de um lançamento corresponde a "${search}": ${picked.candidates
        .slice(0, 8)
        .map(
          (row) =>
            `"${row.description}" ${formatBrl(Number(row.amount_cents))} em ${row.occurred_on} (id ${row.id})`,
        )
        .join("; ")}. Informe o id.`,
    };
  }
  return { ok: false, error: `Lançamento "${search}" não encontrado.` };
}

async function findBill(
  ctx: ToolContext,
  args: { id?: string | undefined; search?: string | undefined },
): Promise<{ ok: true; bill: BillRow } | { ok: false; error: string }> {
  const rows = await fetchBills(ctx);
  const id = (args.id ?? "").trim();
  if (id.length > 0) {
    const byId = rows.find((row) => row.id === id);
    if (byId) return { ok: true, bill: byId };
    if (!args.search) {
      const byName = pickByName(
        rows.map((row) => ({ ...row, name: row.description })),
        id,
      );
      if (byName.match) return { ok: true, bill: byName.match };
    }
    return { ok: false, error: `Conta "${id}" não encontrada.` };
  }

  const search = (args.search ?? "").trim();
  if (search.length === 0)
    return { ok: false, error: "Informe o id ou a descrição (search) da conta." };

  const open = rows.filter(
    (row) => row.status === "aberto" || row.status === "condicional",
  );
  const openPick = pickByName(
    open.map((row) => ({ ...row, name: row.description })),
    search,
  );
  const pool = openPick.candidates.length > 0 || openPick.match ? open : rows;
  const picked = openPick.match
    ? openPick
    : pickByName(
        pool.map((row) => ({ ...row, name: row.description })),
        search,
      );
  if (picked.match) return { ok: true, bill: picked.match };
  if (picked.candidates.length > 1) {
    return {
      ok: false,
      error: `Mais de uma conta corresponde a "${search}": ${picked.candidates
        .slice(0, 8)
        .map(
          (row) =>
            `"${row.description}" ${formatBrl(Number(row.amount_min_cents))} vence ${row.due_on ?? "sem data"} (id ${row.id})`,
        )
        .join("; ")}. Informe o id.`,
    };
  }
  return { ok: false, error: `Conta "${search}" não encontrada.` };
}

async function findBudget(
  ctx: ToolContext,
  args: {
    id?: string | undefined;
    category?: string | undefined;
    month?: string | undefined;
  },
): Promise<{ ok: true; budget: BudgetRow } | { ok: false; error: string }> {
  const { data, error } = await ctx.supabase
    .from("budgets")
    .select(BUDGET_COLS)
    .eq("owner_id", ctx.ownerId)
    .order("month", { ascending: false });
  if (error) {
    return { ok: false, error: dbError("consultar orçamentos", error) };
  }
  const rows = (data ?? []) as BudgetRow[];
  const id = (args.id ?? "").trim();
  if (id.length > 0) {
    const match = isUuid(id) ? rows.find((row) => row.id === id) : undefined;
    if (match) return { ok: true, budget: match };
    return { ok: false, error: `Orçamento "${id}" não encontrado.` };
  }

  const month = resolveMonthExpression(args.month, ctx.today);
  if (!month) return { ok: false, error: "Mês inválido. Use YYYY-MM (ex.: 2026-12)." };

  const categoryRef = (args.category ?? "").trim();
  let categoryId: string | null = null;
  if (categoryRef.length > 0) {
    if (/^(geral|nenhuma|todas|sem categoria)$/i.test(normalizeText(categoryRef))) {
      categoryId = null;
    } else {
      const categories = await fetchCategories(ctx);
      const picked =
        (isUuid(categoryRef)
          ? categories.find((category) => category.id === categoryRef)
          : undefined) ?? pickByName(categories, categoryRef).match;
      if (!picked) {
        return {
          ok: false,
          error: `Categoria "${categoryRef}" não encontrada. Categorias: ${listNames(categories)}.`,
        };
      }
      categoryId = picked.id;
    }
  }

  const matches = rows.filter((row) => {
    if (row.month.slice(0, 7) !== month.slice(0, 7)) return false;
    return (row.category_id ?? null) === categoryId;
  });
  if (matches.length === 0) {
    return {
      ok: false,
      error: `Orçamento não encontrado para ${month.slice(0, 7)} (${categoryId ? categoryRef : "geral"}).`,
    };
  }
  if (matches.length > 1 && !args.category && !args.id) {
    return {
      ok: false,
      error: `Há ${matches.length} orçamentos em ${month.slice(0, 7)}. Informe a categoria ou o id.`,
    };
  }
  return { ok: true, budget: matches[0] as BudgetRow };
}

// --------------------------------------------------------------- handlers

async function handleCreateBill(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const description = String(args.description ?? "").trim();
  const amountCents = amountFromArgs(args);
  if (amountCents === null) {
    return errorOutcome(
      "Informe um valor válido em reais (amount) ou centavos (amount_cents).",
    );
  }
  const dueOn = resolveDateExpression(args.due_on as string | undefined, ctx.today);
  if (!dueOn)
    return errorOutcome(
      "Data de vencimento inválida. Use YYYY-MM-DD ou 'hoje'/'amanhã'.",
    );

  const kind = (args.kind as BillKind | undefined) ?? "pagar";
  const status = (args.status as BillStatus | undefined) ?? "aberto";
  const recurrence = (args.recurrence as BillRecurrence | undefined) ?? "none";
  const priority = typeof args.priority === "number" ? args.priority : 2;
  const id = `bill-${randomUUID()}`;

  const { data, error } = await ctx.supabase
    .from("bills")
    .insert({
      id,
      kind,
      description,
      amount_min_cents: amountCents,
      amount_max_cents: amountCents,
      precision: "exact",
      due_on: dueOn,
      status,
      recurrence,
      source: "assistant",
      note: (args.note as string | undefined) ?? null,
      priority,
    })
    .select(BILL_COLS)
    .single<BillRow>();

  if (error) return errorOutcome(dbError(`criar a conta ${kindLabel(kind)}`, error));
  return {
    ok: true,
    summary: `Conta ${kindLabel(kind)} criada: "${data.description}" ${formatBrl(amountCents)} com vencimento em ${data.due_on ?? "sem data"} (id ${data.id}).`,
    data: { bill: billView(data) },
  };
}

async function handleCreateTransaction(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const amountCents = amountFromArgs(args);
  if (amountCents === null) {
    return errorOutcome(
      "Informe um valor válido em reais (amount) ou centavos (amount_cents).",
    );
  }
  const direction = (args.direction as Direction | undefined) ?? "out";
  const status = (args.status as "pago" | "pendente" | "agendado" | undefined) ?? "pago";
  const occurredOn = resolveDateExpression(
    args.occurred_on as string | undefined,
    ctx.today,
  );
  if (!occurredOn)
    return errorOutcome("Data inválida. Use YYYY-MM-DD ou 'hoje'/'amanhã'.");

  if (status !== "pago") {
    return handleCreateBill(ctx, {
      description: args.description,
      amount_cents: amountCents,
      kind: direction === "in" ? "receber" : "pagar",
      due_on: occurredOn,
      status: "aberto",
      note: args.detail,
    });
  }

  const accountRes = await resolveAccount(ctx, {
    account: args.account as string | undefined,
    account_id: args.account_id as string | undefined,
  });
  if (!accountRes.ok) return errorOutcome(accountRes.error);

  const categoryRes = await resolveCategoryForWrite(
    ctx,
    {
      category: args.category as string | undefined,
      category_id: args.category_id as string | undefined,
    },
    direction,
    { create: true },
  );
  if (!categoryRes.ok) return errorOutcome(categoryRes.error);

  const { data, error } = await ctx.supabase
    .from("transactions")
    .insert({
      occurred_on: occurredOn,
      account_id: accountRes.account.id,
      direction,
      amount_cents: amountCents,
      category_id: categoryRes.category?.id ?? null,
      description: String(args.description).trim(),
      detail: (args.detail as string | undefined) ?? null,
      source: "manual",
    })
    .select(TRANSACTION_COLS)
    .single<TransactionRow>();

  if (error) return errorOutcome(dbError("criar o lançamento", error));

  const label = direction === "in" ? "Receita" : "Despesa";
  const categoryNote = categoryRes.category
    ? ` na categoria "${categoryRes.category.name}"${categoryRes.created ? " (categoria criada)" : ""}`
    : "";
  return {
    ok: true,
    summary: `${label} registrada: "${data.description}" ${formatBrl(amountCents)} em ${data.occurred_on} na conta "${accountRes.account.name}"${categoryNote} (id ${data.id}).`,
    data: {
      kind: "transaction",
      transaction: {
        id: data.id,
        description: data.description,
        amount_cents: amountCents,
        occurred_on: data.occurred_on,
        direction: data.direction,
        account_name: accountRes.account.name,
        category_name: categoryRes.category?.name ?? null,
      },
    },
  };
}

async function handleListTransactions(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const limit =
    typeof args.limit === "number" ? Math.min(100, Math.max(1, args.limit)) : 20;
  let query = ctx.supabase
    .from("transactions")
    .select(TRANSACTION_COLS)
    .eq("owner_id", ctx.ownerId);

  if (typeof args.from === "string" && args.from.trim().length > 0) {
    const from = resolveDateExpression(args.from, ctx.today);
    if (!from) return errorOutcome("Data inicial inválida.");
    query = query.gte("occurred_on", from);
  }
  if (typeof args.to === "string" && args.to.trim().length > 0) {
    const to = resolveDateExpression(args.to, ctx.today);
    if (!to) return errorOutcome("Data final inválida.");
    query = query.lte("occurred_on", to);
  }
  if (args.direction === "in" || args.direction === "out") {
    query = query.eq("direction", args.direction);
  }
  if (typeof args.search === "string" && args.search.trim().length > 0) {
    query = query.ilike("description", `%${args.search.trim()}%`);
  }

  const accounts = await fetchAccounts(ctx);
  const categories = await fetchCategories(ctx);

  if (typeof args.account === "string" && args.account.trim().length > 0) {
    const picked = pickByName(accounts, args.account);
    if (!picked.match) {
      return errorOutcome(
        `Conta "${args.account}" não encontrada. Contas: ${listNames(accounts)}.`,
      );
    }
    query = query.eq("account_id", picked.match.id);
  }
  if (typeof args.category === "string" && args.category.trim().length > 0) {
    const picked = pickByName(categories, args.category);
    if (!picked.match) {
      return errorOutcome(
        `Categoria "${args.category}" não encontrada. Categorias: ${listNames(categories)}.`,
      );
    }
    query = query.eq("category_id", picked.match.id);
  }

  const { data, error } = await query
    .order("occurred_on", { ascending: false })
    .limit(limit)
    .returns<TransactionRow[]>();
  if (error) return errorOutcome(dbError("listar lançamentos", error));

  const accountById = new Map(accounts.map((account) => [account.id, account.name]));
  const categoryById = new Map(
    categories.map((category) => [category.id, category.name]),
  );
  const rows = data ?? [];
  const transactions = rows.map((row) => ({
    id: row.id,
    description: row.description,
    amount_cents: Number(row.amount_cents),
    occurred_on: row.occurred_on,
    direction: row.direction,
    account_name: accountById.get(row.account_id) ?? null,
    category_name: row.category_id ? (categoryById.get(row.category_id) ?? null) : null,
  }));
  const total = transactions.reduce((sum, row) => sum + row.amount_cents, 0);
  return {
    ok: true,
    summary:
      transactions.length === 0
        ? "Nenhum lançamento encontrado com esses filtros."
        : `${transactions.length} lançamento(s) encontrados (soma ${formatBrl(total)}).`,
    data: { transactions },
  };
}

async function handleUpdateTransaction(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const found = await findTransaction(ctx, {
    id: args.id as string | undefined,
    search: args.search as string | undefined,
  });
  if (!found.ok) return errorOutcome(found.error);
  const tx = found.tx;

  const patch: Record<string, unknown> = {};
  if (typeof args.description === "string" && args.description.trim().length > 0) {
    patch.description = args.description.trim();
  }
  if (args.amount !== undefined || args.amount_cents !== undefined) {
    const amountCents = amountFromArgs(args);
    if (amountCents === null)
      return errorOutcome("Valor inválido. Informe amount em reais ou amount_cents.");
    patch.amount_cents = amountCents;
  }
  if (typeof args.occurred_on === "string" && args.occurred_on.trim().length > 0) {
    const occurredOn = resolveDateExpression(args.occurred_on, ctx.today);
    if (!occurredOn) return errorOutcome("Data inválida.");
    patch.occurred_on = occurredOn;
  }
  const nextDirection = (args.direction as Direction | undefined) ?? tx.direction;
  if (args.direction === "in" || args.direction === "out")
    patch.direction = args.direction;
  if (typeof args.detail === "string")
    patch.detail = args.detail.trim().length > 0 ? args.detail.trim() : null;

  let accountName: string | null = null;
  if (typeof args.account === "string" || typeof args.account_id === "string") {
    const accountRes = await resolveAccount(ctx, {
      account: args.account as string | undefined,
      account_id: args.account_id as string | undefined,
    });
    if (!accountRes.ok) return errorOutcome(accountRes.error);
    patch.account_id = accountRes.account.id;
    accountName = accountRes.account.name;
  }

  let categoryName: string | null = null;
  if (typeof args.category === "string" || typeof args.category_id === "string") {
    const categoryRes = await resolveCategoryForWrite(
      ctx,
      {
        category: args.category as string | undefined,
        category_id: args.category_id as string | undefined,
      },
      nextDirection,
      { create: true },
    );
    if (!categoryRes.ok) return errorOutcome(categoryRes.error);
    patch.category_id = categoryRes.category?.id ?? null;
    categoryName = categoryRes.category?.name ?? null;
  }

  if (Object.keys(patch).length === 0) {
    return errorOutcome("Informe ao menos um campo para alterar no lançamento.");
  }

  const { data, error } = await ctx.supabase
    .from("transactions")
    .update(patch)
    .eq("id", tx.id)
    .eq("owner_id", ctx.ownerId)
    .select(TRANSACTION_COLS)
    .single<TransactionRow>();
  if (error) return errorOutcome(dbError("atualizar o lançamento", error));

  return {
    ok: true,
    summary: `Lançamento atualizado: "${data.description}" ${formatBrl(Number(data.amount_cents))} em ${data.occurred_on}${accountName ? ` (conta ${accountName})` : ""}${categoryName ? ` — categoria ${categoryName}` : ""} (id ${data.id}).`,
    data: {
      transaction: {
        id: data.id,
        description: data.description,
        amount_cents: Number(data.amount_cents),
        occurred_on: data.occurred_on,
        direction: data.direction,
        account_name: accountName,
        category_name: categoryName,
      },
    },
  };
}

async function handleDeleteTransaction(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const found = await findTransaction(ctx, {
    id: args.id as string | undefined,
    search: args.search as string | undefined,
  });
  if (!found.ok) return errorOutcome(found.error);
  const tx = found.tx;

  if (tx.transfer_id) {
    return errorOutcome(
      "Este lançamento pertence a uma transferência entre contas e não pode ser excluído isoladamente.",
    );
  }

  // Unlink bills paid by this transaction so they go back to "aberto".
  const { data: paidBills } = await ctx.supabase
    .from("bills")
    .update({ status: "aberto", paid_transaction_id: null })
    .eq("owner_id", ctx.ownerId)
    .eq("paid_transaction_id", tx.id)
    .select("id")
    .returns<{ id: string }[]>();

  const { data: deleted, error } = await ctx.supabase
    .from("transactions")
    .delete()
    .eq("id", tx.id)
    .eq("owner_id", ctx.ownerId)
    .select("id")
    .returns<{ id: string }[]>();
  if (error) return errorOutcome(dbError("excluir o lançamento", error));
  if (!deleted || deleted.length === 0)
    return errorOutcome("Lançamento não encontrado para exclusão.");

  const billNote =
    paidBills && paidBills.length > 0 ? ` A conta vinculada voltou para "aberto".` : "";
  return {
    ok: true,
    summary: `Lançamento excluído: "${tx.description}" ${formatBrl(Number(tx.amount_cents))} de ${tx.occurred_on} (id ${tx.id}).${billNote}`,
    data: { deleted_id: tx.id },
  };
}

async function handleListBills(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const limit =
    typeof args.limit === "number" ? Math.min(100, Math.max(1, args.limit)) : 30;
  let query = ctx.supabase.from("bills").select(BILL_COLS).eq("owner_id", ctx.ownerId);
  const status = args.status as string | undefined;
  if (!status || (status !== "all" && status !== "todos")) {
    query = query.eq("status", status ?? "aberto");
  }
  if (args.kind === "pagar" || args.kind === "receber")
    query = query.eq("kind", args.kind);
  if (typeof args.search === "string" && args.search.trim().length > 0) {
    query = query.ilike("description", `%${args.search.trim()}%`);
  }
  if (typeof args.due_to === "string" && args.due_to.trim().length > 0) {
    const dueTo = resolveDateExpression(args.due_to, ctx.today);
    if (!dueTo) return errorOutcome("Data de vencimento inválida.");
    query = query.lte("due_on", dueTo);
  }

  const { data, error } = await query
    .order("due_on", { ascending: true, nullsFirst: false })
    .limit(limit)
    .returns<BillRow[]>();
  if (error) return errorOutcome(dbError("listar contas a pagar/receber", error));

  const bills = (data ?? []).map(billView);
  const total = bills.reduce((sum, bill) => sum + Number(bill.amount_cents), 0);
  return {
    ok: true,
    summary:
      bills.length === 0
        ? "Nenhuma conta encontrada com esses filtros."
        : `${bills.length} conta(s) (soma ${formatBrl(total)}): ${bills
            .slice(0, 8)
            .map(
              (bill) =>
                `"${bill.description}" ${formatBrl(Number(bill.amount_cents))} (${bill.kind}, ${bill.status}, vence ${bill.due_on ?? "sem data"})`,
            )
            .join("; ")}.`,
    data: { bills },
  };
}

async function handleUpdateBill(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const found = await findBill(ctx, {
    id: args.id as string | undefined,
    search: args.search as string | undefined,
  });
  if (!found.ok) return errorOutcome(found.error);
  const bill = found.bill;

  const patch: Record<string, unknown> = {};
  if (typeof args.description === "string" && args.description.trim().length > 0) {
    patch.description = args.description.trim();
  }
  if (args.amount !== undefined || args.amount_cents !== undefined) {
    const amountCents = amountFromArgs(args);
    if (amountCents === null)
      return errorOutcome("Valor inválido. Informe amount em reais ou amount_cents.");
    patch.amount_min_cents = amountCents;
    patch.amount_max_cents = amountCents;
    patch.precision = "exact";
  }
  if (args.kind === "pagar" || args.kind === "receber") patch.kind = args.kind;
  if (typeof args.due_on === "string" && args.due_on.trim().length > 0) {
    const dueOn = resolveDateExpression(args.due_on, ctx.today);
    if (!dueOn) return errorOutcome("Data de vencimento inválida.");
    patch.due_on = dueOn;
  }
  if (args.recurrence === "monthly" || args.recurrence === "none")
    patch.recurrence = args.recurrence;
  if (typeof args.status === "string") patch.status = args.status;
  if (typeof args.priority === "number") patch.priority = args.priority;
  if (typeof args.note === "string")
    patch.note = args.note.trim().length > 0 ? args.note.trim() : null;

  if (Object.keys(patch).length === 0)
    return errorOutcome("Informe ao menos um campo para alterar a conta.");

  const { data, error } = await ctx.supabase
    .from("bills")
    .update(patch)
    .eq("id", bill.id)
    .eq("owner_id", ctx.ownerId)
    .select(BILL_COLS)
    .single<BillRow>();
  if (error) return errorOutcome(dbError("atualizar a conta", error));

  return {
    ok: true,
    summary: `Conta ${kindLabel(data.kind)} atualizada: "${data.description}" ${formatBrl(Number(data.amount_min_cents))}, vence ${data.due_on ?? "sem data"}, status ${data.status} (id ${data.id}).`,
    data: { bill: billView(data) },
  };
}

async function handleDeleteBill(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const found = await findBill(ctx, {
    id: args.id as string | undefined,
    search: args.search as string | undefined,
  });
  if (!found.ok) return errorOutcome(found.error);
  const bill = found.bill;

  const { data: deleted, error } = await ctx.supabase
    .from("bills")
    .delete()
    .eq("id", bill.id)
    .eq("owner_id", ctx.ownerId)
    .select("id")
    .returns<{ id: string }[]>();
  if (error) return errorOutcome(dbError("excluir a conta", error));
  if (!deleted || deleted.length === 0)
    return errorOutcome("Conta não encontrada para exclusão.");

  return {
    ok: true,
    summary: `Conta ${kindLabel(bill.kind)} excluída: "${bill.description}" ${formatBrl(Number(bill.amount_min_cents))} (id ${bill.id}).`,
    data: { deleted_id: bill.id },
  };
}

async function handleMarkBillPaid(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const found = await findBill(ctx, {
    id: args.id as string | undefined,
    search: args.search as string | undefined,
  });
  if (!found.ok) return errorOutcome(found.error);
  const billRow = found.bill;
  const bill = rowToBill(billRow);
  if (!bill) return errorOutcome("Os dados da conta estão inválidos.");

  const occurredOn = resolveDateExpression(
    args.occurred_on as string | undefined,
    ctx.today,
  );
  if (!occurredOn) return errorOutcome("Data de pagamento inválida.");

  const accountRes = await resolveAccount(ctx, {
    account: args.account as string | undefined,
    account_id: args.account_id as string | undefined,
  });
  if (!accountRes.ok) return errorOutcome(accountRes.error);

  const categoryRes = await resolveCategoryForWrite(
    ctx,
    {
      category: args.category as string | undefined,
      category_id: args.category_id as string | undefined,
    },
    bill.kind === "pagar" ? "out" : "in",
    { create: true },
  );
  if (!categoryRes.ok) return errorOutcome(categoryRes.error);

  let amountCents: number | null = null;
  if (args.amount !== undefined || args.amount_cents !== undefined) {
    amountCents = amountFromArgs(args);
    if (amountCents === null) return errorOutcome("Valor pago/recebido inválido.");
  }

  const resolution = resolveBillPayment(bill, {
    accountId: accountRes.account.id,
    occurredOn,
    amountCents,
    categoryId: categoryRes.category?.id ?? null,
  });
  if (!resolution.ok) return errorOutcome(resolution.message);

  const { transaction, billStatus, nextBill } = resolution;

  let transactionId: string | null = null;
  let insertedByThisCall = false;
  const { data: inserted, error: insertError } = await ctx.supabase
    .from("transactions")
    .insert({
      occurred_on: transaction.occurredOn,
      account_id: transaction.accountId,
      direction: transaction.direction,
      amount_cents: transaction.amountCents,
      category_id: transaction.categoryId,
      description: transaction.description,
      detail: transaction.detail,
      source: "manual",
      external_hash: transaction.externalHash,
    })
    .select("id")
    .single<{ id: string }>();

  if (insertError) {
    if (insertError.code !== "23505") {
      return errorOutcome(dbError("registrar o pagamento", insertError));
    }
    const { data: existing, error: existingError } = await ctx.supabase
      .from("transactions")
      .select("id")
      .eq("owner_id", ctx.ownerId)
      .eq("external_hash", transaction.externalHash)
      .maybeSingle<{ id: string }>();
    if (existingError || !existing) {
      return errorOutcome(dbError("registrar o pagamento", insertError));
    }
    transactionId = existing.id;
  } else if (inserted) {
    transactionId = inserted.id;
    insertedByThisCall = true;
  }
  if (!transactionId) return errorOutcome("Não foi possível registrar o pagamento.");

  const { data: linked, error: linkError } = await ctx.supabase
    .from("bills")
    .update({ status: billStatus, paid_transaction_id: transactionId })
    .eq("id", bill.id)
    .eq("owner_id", ctx.ownerId)
    .is("paid_transaction_id", null)
    .select("id")
    .returns<{ id: string }[]>();

  if (linkError) {
    if (insertedByThisCall)
      await ctx.supabase.from("transactions").delete().eq("id", transactionId);
    return errorOutcome(dbError("vincular o pagamento à conta", linkError));
  }
  if (!linked || linked.length === 0) {
    if (insertedByThisCall)
      await ctx.supabase.from("transactions").delete().eq("id", transactionId);
    return errorOutcome("Esta conta já foi paga: o lançamento vinculado já existe.");
  }

  if (nextBill) {
    await ctx.supabase.from("bills").upsert(
      {
        owner_id: ctx.ownerId,
        id: nextBill.id,
        kind: nextBill.kind,
        description: nextBill.description,
        amount_min_cents: nextBill.amountMinCents,
        amount_max_cents: nextBill.amountMaxCents,
        precision: nextBill.precision,
        due_on: nextBill.dueOn,
        status: "aberto",
        recurrence: nextBill.recurrence,
        source: nextBill.source,
        note: nextBill.note,
        priority: nextBill.priority,
        paid_transaction_id: null,
      },
      { onConflict: "owner_id,id", ignoreDuplicates: true },
    );
  }

  const verb = bill.kind === "pagar" ? "paga" : "recebida";
  const nextNote = nextBill
    ? ` Próxima ocorrência criada para ${nextBill.dueOn ?? "o próximo mês"}.`
    : "";
  return {
    ok: true,
    summary: `Conta "${bill.description}" marcada como ${verb}: lançamento de ${formatBrl(transaction.amountCents)} em ${occurredOn} na conta "${accountRes.account.name}" (id ${transactionId}).${nextNote}`,
    data: {
      transaction_id: transactionId,
      bill_status: billStatus,
      amount_cents: transaction.amountCents,
      occurred_on: occurredOn,
      account_name: accountRes.account.name,
    },
  };
}

// -------------------------------------------------------- simple handlers

function handleListAccounts(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  return fetchAccounts(ctx).then((accounts) => {
    const rows =
      args.include_inactive === true ? accounts : accounts.filter((row) => row.is_active);
    return {
      ok: true,
      summary:
        rows.length === 0
          ? "Nenhuma conta cadastrada."
          : `${rows.length} conta(s): ${rows
              .map(
                (row) =>
                  `"${row.name}" (${row.kind}, ${row.is_active ? "ativa" : "inativa"})`,
              )
              .join(", ")}.`,
      data: { accounts: rows.map(accountView) },
    };
  });
}

async function handleCreateAccount(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const name = String(args.name ?? "").trim();
  const kind = (args.kind as AccountKind | undefined) ?? "cash";
  let openingCents = 0;
  if (
    typeof args.opening_cents === "number" &&
    Number.isInteger(args.opening_cents) &&
    args.opening_cents >= 0
  ) {
    openingCents = args.opening_cents;
  } else if (args.opening_balance !== undefined && args.opening_balance !== null) {
    const trimmed = String(args.opening_balance).trim();
    if (/^0([.,]0+)?$/.test(trimmed)) openingCents = 0;
    else {
      const parsed = parseBrlAmountToCents(args.opening_balance);
      if (parsed === null) return errorOutcome("Saldo inicial inválido.");
      openingCents = parsed;
    }
  }

  const { data, error } = await ctx.supabase
    .from("accounts")
    .insert({
      name,
      kind,
      opening_cents: openingCents,
      institution: (args.institution as string | undefined) ?? null,
      note: (args.note as string | undefined) ?? null,
      usable: typeof args.usable === "boolean" ? args.usable : kind !== "card",
      outside_balance:
        typeof args.outside_balance === "boolean"
          ? args.outside_balance
          : kind === "card",
    })
    .select(ACCOUNT_COLS)
    .single<AccountRow>();
  if (error) {
    if (error.code === "23505")
      return errorOutcome(`Já existe uma conta chamada "${name}".`);
    return errorOutcome(dbError("criar a conta", error));
  }
  return {
    ok: true,
    summary: `Conta criada: "${data.name}" (${data.kind}) com saldo inicial ${formatBrl(Number(data.opening_cents))} (id ${data.id}).`,
    data: { account: accountView(data) },
  };
}

async function handleUpdateAccount(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const accounts = await fetchAccounts(ctx);
  const ref = String(args.id ?? args.name ?? "").trim();
  if (ref.length === 0) return errorOutcome("Informe o id ou o nome da conta.");
  const byId = isUuid(ref) ? accounts.find((account) => account.id === ref) : undefined;
  const picked = byId ? { match: byId, candidates: [byId] } : pickByName(accounts, ref);
  if (!picked.match) {
    if (picked.candidates.length > 1) {
      return errorOutcome(
        `Mais de uma conta corresponde a "${ref}": ${listNames(picked.candidates)}.`,
      );
    }
    return errorOutcome(`Conta "${ref}" não encontrada. Contas: ${listNames(accounts)}.`);
  }

  const patch: Record<string, unknown> = {};
  if (typeof args.new_name === "string" && args.new_name.trim().length > 0)
    patch.name = args.new_name.trim();
  if (typeof args.kind === "string") patch.kind = args.kind;
  if (typeof args.institution === "string")
    patch.institution =
      args.institution.trim().length > 0 ? args.institution.trim() : null;
  if (typeof args.note === "string")
    patch.note = args.note.trim().length > 0 ? args.note.trim() : null;
  if (typeof args.usable === "boolean") patch.usable = args.usable;
  if (typeof args.outside_balance === "boolean")
    patch.outside_balance = args.outside_balance;
  if (typeof args.is_active === "boolean") patch.is_active = args.is_active;
  if (
    typeof args.opening_cents === "number" &&
    Number.isInteger(args.opening_cents) &&
    args.opening_cents >= 0
  ) {
    patch.opening_cents = args.opening_cents;
  } else if (args.opening_balance !== undefined && args.opening_balance !== null) {
    const parsed = parseBrlAmountToCents(args.opening_balance);
    patch.opening_cents = parsed ?? 0;
  }
  if (Object.keys(patch).length === 0)
    return errorOutcome("Informe ao menos um campo para alterar a conta.");

  const { data, error } = await ctx.supabase
    .from("accounts")
    .update(patch)
    .eq("id", picked.match.id)
    .eq("owner_id", ctx.ownerId)
    .select(ACCOUNT_COLS)
    .single<AccountRow>();
  if (error) return errorOutcome(dbError("atualizar a conta", error));
  return {
    ok: true,
    summary: `Conta atualizada: "${data.name}" (${data.kind}), saldo inicial ${formatBrl(Number(data.opening_cents))}, ${data.is_active ? "ativa" : "inativa"} (id ${data.id}).`,
    data: { account: accountView(data) },
  };
}

async function handleDeleteAccount(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const accounts = await fetchAccounts(ctx);
  const ref = String(args.id ?? args.name ?? "").trim();
  if (ref.length === 0) return errorOutcome("Informe o id ou o nome da conta.");
  const byId = isUuid(ref) ? accounts.find((account) => account.id === ref) : undefined;
  const picked = byId ? { match: byId, candidates: [byId] } : pickByName(accounts, ref);
  if (!picked.match) {
    if (picked.candidates.length > 1) {
      return errorOutcome(
        `Mais de uma conta corresponde a "${ref}": ${listNames(picked.candidates)}.`,
      );
    }
    return errorOutcome(`Conta "${ref}" não encontrada.`);
  }
  const account = picked.match;

  const { count: txCount } = await ctx.supabase
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", ctx.ownerId)
    .eq("account_id", account.id);
  const { count: transferCount } = await ctx.supabase
    .from("transfers")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", ctx.ownerId)
    .or(`from_account_id.eq.${account.id},to_account_id.eq.${account.id}`);
  const blockers = (txCount ?? 0) + (transferCount ?? 0);
  if (blockers > 0) {
    return errorOutcome(
      `A conta "${account.name}" possui ${txCount ?? 0} lançamento(s) e ${transferCount ?? 0} transferência(s). Exclua ou mova esses registros antes de excluir a conta.`,
    );
  }

  const { data: deleted, error } = await ctx.supabase
    .from("accounts")
    .delete()
    .eq("id", account.id)
    .eq("owner_id", ctx.ownerId)
    .select("id")
    .returns<{ id: string }[]>();
  if (error) return errorOutcome(dbError("excluir a conta", error));
  if (!deleted || deleted.length === 0)
    return errorOutcome("Conta não encontrada para exclusão.");
  return {
    ok: true,
    summary: `Conta excluída: "${account.name}" (id ${account.id}).`,
    data: { deleted_id: account.id },
  };
}

async function handleListCategories(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const categories = await fetchCategories(ctx);
  const rows = categories.filter((category) => {
    if (args.include_inactive !== true && !category.is_active) return false;
    if (
      (args.direction === "in" || args.direction === "out") &&
      category.direction !== args.direction
    )
      return false;
    return true;
  });
  return {
    ok: true,
    summary:
      rows.length === 0
        ? "Nenhuma categoria encontrada."
        : `${rows.length} categoria(s): ${rows.map((row) => `"${row.name}" (${row.direction === "in" ? "entrada" : "saída"})`).join(", ")}.`,
    data: { categories: rows.map(categoryView) },
  };
}

async function handleCreateCategory(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const name = String(args.name ?? "").trim();
  const direction = (args.direction as Direction | undefined) ?? "out";
  const { data, error } = await ctx.supabase
    .from("categories")
    .insert({ name, direction, color: (args.color as string | undefined) ?? null })
    .select(CATEGORY_COLS)
    .single<CategoryRow>();
  if (error) {
    if (error.code === "23505") {
      return errorOutcome(
        `Já existe a categoria "${name}" (${directionLabel(direction)}).`,
      );
    }
    return errorOutcome(dbError("criar a categoria", error));
  }
  return {
    ok: true,
    summary: `Categoria criada: "${data.name}" (${directionLabel(data.direction)}) (id ${data.id}).`,
    data: { category: categoryView(data) },
  };
}

async function handleUpdateCategory(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const categories = await fetchCategories(ctx);
  const ref = String(args.id ?? args.name ?? "").trim();
  if (ref.length === 0) return errorOutcome("Informe o id ou o nome da categoria.");
  let match: CategoryRow | null | undefined = isUuid(ref)
    ? categories.find((category) => category.id === ref)
    : undefined;
  let candidates: CategoryRow[] = [];
  if (!match) {
    const pool = categories.filter((category) => {
      if (args.direction !== "in" && args.direction !== "out") return true;
      return category.direction === args.direction;
    });
    const picked = pickByName(pool, ref);
    match = picked.match;
    candidates = picked.candidates;
  }
  if (!match) {
    if (candidates.length > 1) {
      return errorOutcome(
        `Mais de uma categoria corresponde a "${ref}": ${listNames(candidates)}.`,
      );
    }
    return errorOutcome(
      `Categoria "${ref}" não encontrada. Categorias: ${listNames(categories)}.`,
    );
  }

  const patch: Record<string, unknown> = {};
  if (typeof args.new_name === "string" && args.new_name.trim().length > 0)
    patch.name = args.new_name.trim();
  if (args.new_direction === "in" || args.new_direction === "out")
    patch.direction = args.new_direction;
  if (typeof args.color === "string")
    patch.color = args.color.trim().length > 0 ? args.color.trim() : null;
  if (typeof args.is_active === "boolean") patch.is_active = args.is_active;
  if (Object.keys(patch).length === 0)
    return errorOutcome("Informe ao menos um campo para alterar a categoria.");

  const { data, error } = await ctx.supabase
    .from("categories")
    .update(patch)
    .eq("id", match.id)
    .eq("owner_id", ctx.ownerId)
    .select(CATEGORY_COLS)
    .single<CategoryRow>();
  if (error) return errorOutcome(dbError("atualizar a categoria", error));
  return {
    ok: true,
    summary: `Categoria atualizada: "${data.name}" (${directionLabel(data.direction)}) (id ${data.id}).`,
    data: { category: categoryView(data) },
  };
}

async function handleDeleteCategory(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const categories = await fetchCategories(ctx);
  const ref = String(args.id ?? args.name ?? "").trim();
  if (ref.length === 0) return errorOutcome("Informe o id ou o nome da categoria.");
  let match = isUuid(ref)
    ? categories.find((category) => category.id === ref)
    : undefined;
  if (!match) {
    const pool = categories.filter((category) => {
      if (args.direction !== "in" && args.direction !== "out") return true;
      return category.direction === args.direction;
    });
    const picked = pickByName(pool, ref);
    match = picked.match ?? undefined;
    if (!match && picked.candidates.length > 1) {
      return errorOutcome(
        `Mais de uma categoria corresponde a "${ref}": ${listNames(picked.candidates)}.`,
      );
    }
  }
  if (!match) return errorOutcome(`Categoria "${ref}" não encontrada.`);

  const { data: deleted, error } = await ctx.supabase
    .from("categories")
    .delete()
    .eq("id", match.id)
    .eq("owner_id", ctx.ownerId)
    .select("id")
    .returns<{ id: string }[]>();
  if (error) return errorOutcome(dbError("excluir a categoria", error));
  if (!deleted || deleted.length === 0)
    return errorOutcome("Categoria não encontrada para exclusão.");
  return {
    ok: true,
    summary: `Categoria excluída: "${match.name}" (id ${match.id}). Os lançamentos dela ficaram sem categoria.`,
    data: { deleted_id: match.id },
  };
}

async function handleListBudgets(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const month = args.month
    ? resolveMonthExpression(args.month as string, ctx.today)
    : null;
  if (args.month && !month) return errorOutcome("Mês inválido. Use YYYY-MM.");

  const { data, error } = await ctx.supabase
    .from("budgets")
    .select(BUDGET_COLS)
    .eq("owner_id", ctx.ownerId)
    .order("month", { ascending: false })
    .returns<BudgetRow[]>();
  if (error) return errorOutcome(dbError("listar orçamentos", error));

  const categories = await fetchCategories(ctx);
  const categoryById = new Map(
    categories.map((category) => [category.id, category.name]),
  );
  let rows = data ?? [];
  if (month) rows = rows.filter((row) => row.month.slice(0, 7) === month.slice(0, 7));
  if (typeof args.category === "string" && args.category.trim().length > 0) {
    const picked = pickByName(categories, args.category);
    if (!picked.match) {
      return errorOutcome(
        `Categoria "${args.category}" não encontrada. Categorias: ${listNames(categories)}.`,
      );
    }
    rows = rows.filter((row) => row.category_id === picked.match?.id);
  }

  const budgets = rows.map((row) =>
    budgetView(row, row.category_id ? (categoryById.get(row.category_id) ?? null) : null),
  );
  return {
    ok: true,
    summary:
      budgets.length === 0
        ? "Nenhum orçamento cadastrado."
        : `${budgets.length} orçamento(s): ${budgets
            .map(
              (budget) =>
                `${budget.category_name ?? "geral"} em ${budget.month.slice(0, 7)}: ${formatBrl(Number(budget.amount_cents))}`,
            )
            .join("; ")}.`,
    data: { budgets },
  };
}

async function handleCreateBudget(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const amountCents = amountFromArgs(args);
  if (amountCents === null)
    return errorOutcome(
      "Informe um valor válido em reais (amount) ou centavos (amount_cents).",
    );
  const month = resolveMonthExpression(args.month as string | undefined, ctx.today);
  if (!month) return errorOutcome("Mês inválido. Use YYYY-MM.");

  let categoryId: string | null = null;
  let categoryName: string | null = null;
  const categoryRef = String(args.category ?? args.category_id ?? "").trim();
  if (categoryRef.length > 0) {
    const categories = await fetchCategories(ctx);
    const match = isUuid(categoryRef)
      ? categories.find((category) => category.id === categoryRef)
      : pickByName(categories, categoryRef).match;
    if (!match) {
      return errorOutcome(
        `Categoria "${categoryRef}" não encontrada. Categorias: ${listNames(categories)}.`,
      );
    }
    categoryId = match.id;
    categoryName = match.name;
  }

  let existingQuery = ctx.supabase
    .from("budgets")
    .select("id")
    .eq("owner_id", ctx.ownerId)
    .eq("month", month);
  existingQuery = categoryId
    ? existingQuery.eq("category_id", categoryId)
    : existingQuery.is("category_id", null);
  const { data: existing } = await existingQuery.maybeSingle<{ id: string }>();
  if (existing) {
    return errorOutcome(
      `Já existe orçamento para ${categoryName ?? "geral"} em ${month.slice(0, 7)} (id ${existing.id}); use update_budget.`,
    );
  }

  const { data, error } = await ctx.supabase
    .from("budgets")
    .insert({
      category_id: categoryId,
      month,
      amount_cents: amountCents,
      note: (args.note as string | undefined) ?? null,
    })
    .select(BUDGET_COLS)
    .single<BudgetRow>();
  if (error) return errorOutcome(dbError("criar o orçamento", error));
  return {
    ok: true,
    summary: `Orçamento criado: ${categoryName ?? "geral"} em ${month.slice(0, 7)} de ${formatBrl(amountCents)} (id ${data.id}).`,
    data: { budget: budgetView(data, categoryName) },
  };
}

async function handleUpdateBudget(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const found = await findBudget(ctx, {
    id: args.id as string | undefined,
    category: args.category as string | undefined,
    month: args.month as string | undefined,
  });
  if (!found.ok) return errorOutcome(found.error);
  const budget = found.budget;

  const patch: Record<string, unknown> = {};
  if (args.amount !== undefined || args.amount_cents !== undefined) {
    const amountCents = amountFromArgs(args);
    if (amountCents === null) return errorOutcome("Valor inválido.");
    patch.amount_cents = amountCents;
  } else if (args.new_amount !== undefined || args.new_amount_cents !== undefined) {
    const amountCents = amountFromArgs({
      amount: args.new_amount,
      amount_cents: args.new_amount_cents,
    });
    if (amountCents === null) return errorOutcome("Valor inválido.");
    patch.amount_cents = amountCents;
  }
  if (typeof args.note === "string")
    patch.note = args.note.trim().length > 0 ? args.note.trim() : null;
  if (typeof args.new_month === "string" && args.new_month.trim().length > 0) {
    const month = resolveMonthExpression(args.new_month, ctx.today);
    if (!month) return errorOutcome("Mês inválido.");
    patch.month = month;
  }
  if (typeof args.new_category === "string") {
    const ref = args.new_category.trim();
    if (/^(geral|nenhuma|todas|sem categoria)$/i.test(normalizeText(ref))) {
      patch.category_id = null;
    } else {
      const categories = await fetchCategories(ctx);
      const match = isUuid(ref)
        ? categories.find((category) => category.id === ref)
        : pickByName(categories, ref).match;
      if (!match)
        return errorOutcome(
          `Categoria "${ref}" não encontrada. Categorias: ${listNames(categories)}.`,
        );
      patch.category_id = match.id;
    }
  }
  if (Object.keys(patch).length === 0)
    return errorOutcome("Informe ao menos um campo para alterar o orçamento.");

  const { data, error } = await ctx.supabase
    .from("budgets")
    .update(patch)
    .eq("id", budget.id)
    .eq("owner_id", ctx.ownerId)
    .select(BUDGET_COLS)
    .single<BudgetRow>();
  if (error) return errorOutcome(dbError("atualizar o orçamento", error));
  const categories = await fetchCategories(ctx);
  const categoryName = data.category_id
    ? (categories.find((category) => category.id === data.category_id)?.name ?? null)
    : null;
  return {
    ok: true,
    summary: `Orçamento atualizado: ${categoryName ?? "geral"} em ${data.month.slice(0, 7)} de ${formatBrl(Number(data.amount_cents))} (id ${data.id}).`,
    data: { budget: budgetView(data, categoryName) },
  };
}

async function handleDeleteBudget(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const found = await findBudget(ctx, {
    id: args.id as string | undefined,
    category: args.category as string | undefined,
    month: args.month as string | undefined,
  });
  if (!found.ok) return errorOutcome(found.error);
  const budget = found.budget;

  const { data: deleted, error } = await ctx.supabase
    .from("budgets")
    .delete()
    .eq("id", budget.id)
    .eq("owner_id", ctx.ownerId)
    .select("id")
    .returns<{ id: string }[]>();
  if (error) return errorOutcome(dbError("excluir o orçamento", error));
  if (!deleted || deleted.length === 0)
    return errorOutcome("Orçamento não encontrado para exclusão.");
  return {
    ok: true,
    summary: `Orçamento excluído: ${budget.month.slice(0, 7)} (id ${budget.id}).`,
    data: { deleted_id: budget.id },
  };
}

// --------------------------------------------------------------- dispatcher

export function createAssistantToolExecutor(ctx: ToolContext) {
  return async (name: string, rawArgs: unknown): Promise<AgentToolOutcome> => {
    if (!TOOL_NAMES.has(name)) {
      return errorOutcome(`Ferramenta desconhecida: ${name}.`);
    }
    const parsed = parseToolCallArguments(name, rawArgs);
    if (!parsed.ok) return errorOutcome(parsed.error);
    const args = parsed.args;

    switch (name) {
      case "list_accounts":
        return handleListAccounts(ctx, args);
      case "create_account":
        return handleCreateAccount(ctx, args);
      case "update_account":
        return handleUpdateAccount(ctx, args);
      case "delete_account":
        return handleDeleteAccount(ctx, args);
      case "list_categories":
        return handleListCategories(ctx, args);
      case "create_category":
        return handleCreateCategory(ctx, args);
      case "update_category":
        return handleUpdateCategory(ctx, args);
      case "delete_category":
        return handleDeleteCategory(ctx, args);
      case "list_transactions":
        return handleListTransactions(ctx, args);
      case "create_transaction":
        return handleCreateTransaction(ctx, args);
      case "update_transaction":
        return handleUpdateTransaction(ctx, args);
      case "delete_transaction":
        return handleDeleteTransaction(ctx, args);
      case "list_bills":
        return handleListBills(ctx, args);
      case "create_bill":
        return handleCreateBill(ctx, args);
      case "update_bill":
        return handleUpdateBill(ctx, args);
      case "delete_bill":
        return handleDeleteBill(ctx, args);
      case "mark_bill_paid":
        return handleMarkBillPaid(ctx, args);
      case "list_budgets":
        return handleListBudgets(ctx, args);
      case "create_budget":
        return handleCreateBudget(ctx, args);
      case "update_budget":
        return handleUpdateBudget(ctx, args);
      case "delete_budget":
        return handleDeleteBudget(ctx, args);
      default:
        return errorOutcome(`Ferramenta desconhecida: ${name}.`);
    }
  };
}

export type AssistantToolExecutor = ReturnType<typeof createAssistantToolExecutor>;
export type { BillRow, BudgetRow, TransactionRow };
