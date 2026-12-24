/**
 * MCP budget tools (MIMONEY-MCP-03): monthly budgets on the `budgets` table.
 *
 * Read (scope `read`):
 *   - get_budget    one budget by id or by (month, category_id); category_id
 *                   null = general budget;
 *   - list_budgets  budgets filtered by month and/or category_id (absent = all,
 *                   null = general only).
 *
 * Write (scope `write`, `buildWriteTool` envelope: idempotency_key + dry_run):
 *   - upsert_budget creates or updates the single row for
 *                   (owner_id, category_id, month) — the unique index treats a
 *                   null category as its own key — and previews on dry_run.
 *
 * Persistence is injected via `BudgetSource` (Supabase service_role in
 * production; in-memory in unit tests). Every source call is owner-scoped.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { IdempotencyStore } from "../idempotency";
import type { ToolContext, ToolDefinition, ToolInputSchema } from "../registry";
import { buildWriteTool, type WriteBodyContext } from "../write";
import { formatBrl } from "./read";

// -------------------------------------------------------------------- source

export interface Budget {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  /** Calendar month `YYYY-MM`. */
  month: string;
  amountCents: number;
  note: string | null;
}

export interface BudgetListFilter {
  month?: string;
  /** `undefined` = any category; `null` = general budget only; string = that category. */
  categoryId?: string | null;
}

export interface BudgetUpsertValues {
  categoryId: string | null;
  month: string;
  amountCents: number;
  note: string | null;
}

export interface BudgetSource {
  listBudgets(ownerId: string, filter: BudgetListFilter): Promise<Budget[]>;
  getBudget(ownerId: string, id: string): Promise<Budget | null>;
  findBudget(
    ownerId: string,
    categoryId: string | null,
    month: string,
  ): Promise<Budget | null>;
  findCategory(
    ownerId: string,
    categoryId: string,
  ): Promise<{ id: string; name: string } | null>;
  insertBudget(ownerId: string, values: BudgetUpsertValues): Promise<Budget>;
  updateBudget(ownerId: string, id: string, values: BudgetUpsertValues): Promise<Budget>;
}

export interface BudgetReadToolOptions {
  /** Injected clock is not needed: months are explicit YYYY-MM. */
  source: BudgetSource;
}

export interface BudgetWriteToolOptions {
  source: BudgetSource;
  /** Injected idempotency store (unit tests); defaults to the Supabase store. */
  store?: IdempotencyStore;
}

// ------------------------------------------------------------------- helpers

export const BudgetMonth = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month deve ser YYYY-MM (ex.: 2026-12)");

function ok(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(raiz)"}: ${issue.message}`)
    .join("; ");
}

function toInputSchema(schema: z.ZodType): ToolInputSchema {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return json as unknown as ToolInputSchema;
}

function budgetView(budget: Budget): Record<string, unknown> {
  return {
    id: budget.id,
    categoryId: budget.categoryId,
    categoryName: budget.categoryName,
    month: budget.month,
    amountCents: budget.amountCents,
    amountBrl: formatBrl(budget.amountCents),
    note: budget.note,
  };
}

function labelFor(categoryId: string | null, categoryName: string | null): string {
  if (categoryId === null) return "geral";
  return categoryName ?? categoryId;
}

// -------------------------------------------------------------------- reads

const GetBudgetInput = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Id do orçamento (opcional; alternativo a month + category_id)."),
    month: BudgetMonth.optional().describe("Mês YYYY-MM (ex.: 2026-12)."),
    category_id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe("Categoria do orçamento; null/omitido = orçamento geral."),
  })
  .strict()
  .refine((value) => value.id !== undefined || value.month !== undefined, {
    message: "informe id ou month",
  });

const ListBudgetsInput = z
  .object({
    month: BudgetMonth.optional().describe("Filtra por mês YYYY-MM."),
    category_id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe(
        "Filtra por categoria: id da categoria; null = somente orçamento geral; omitido = todas.",
      ),
  })
  .strict();

function buildGetBudget(source: BudgetSource): ToolDefinition {
  return {
    name: "get_budget",
    title: "Consultar orçamento mensal",
    description:
      "Retorna um orçamento mensal da tabela budgets. Localize por id ou por month (YYYY-MM) + category_id (null/omitido = orçamento geral). Valores em centavos, com amountBrl de conveniência. Escopo read; sempre filtrado pelo dono do token.",
    scope: "read",
    inputSchema: toInputSchema(GetBudgetInput),
    handler: async (input, context) => {
      const parsed = GetBudgetInput.safeParse(input);
      if (!parsed.success) {
        return fail(
          `Parâmetros inválidos para get_budget: ${describeIssues(parsed.error)}`,
        );
      }
      const args = parsed.data;
      try {
        const budget = args.id
          ? await source.getBudget(context.ownerId, args.id)
          : await source.findBudget(
              context.ownerId,
              args.category_id ?? null,
              args.month as string,
            );
        if (!budget) {
          const where = args.id
            ? `id ${args.id}`
            : `${args.month} (${labelFor(args.category_id ?? null, null)})`;
          return fail(`Orçamento não encontrado para ${where}.`);
        }
        return ok({ budget: budgetView(budget) });
      } catch (error) {
        return fail(`get_budget falhou: ${errorMessage(error)}`);
      }
    },
  };
}

function buildListBudgets(source: BudgetSource): ToolDefinition {
  return {
    name: "list_budgets",
    title: "Listar orçamentos mensais",
    description:
      "Lista os orçamentos mensais do dono do token (tabela budgets), opcionalmente filtrados por month (YYYY-MM) e category_id (null = somente geral; omitido = todas). Ordenado por mês decrescente. Valores em centavos. Escopo read; sempre filtrado pelo dono do token.",
    scope: "read",
    inputSchema: toInputSchema(ListBudgetsInput),
    handler: async (input, context) => {
      const parsed = ListBudgetsInput.safeParse(input);
      if (!parsed.success) {
        return fail(
          `Parâmetros inválidos para list_budgets: ${describeIssues(parsed.error)}`,
        );
      }
      const args = parsed.data;
      const filter: BudgetListFilter = {};
      if (args.month !== undefined) filter.month = args.month;
      if (Object.hasOwn(args, "category_id")) {
        filter.categoryId = args.category_id ?? null;
      }
      try {
        const budgets = await source.listBudgets(context.ownerId, filter);
        return ok({
          month: args.month ?? null,
          categoryId: filter.categoryId === undefined ? null : filter.categoryId,
          count: budgets.length,
          budgets: budgets.map(budgetView),
        });
      } catch (error) {
        return fail(`list_budgets falhou: ${errorMessage(error)}`);
      }
    },
  };
}

export function buildBudgetReadTools(source: BudgetSource): ToolDefinition[] {
  return [buildGetBudget(source), buildListBudgets(source)];
}

// -------------------------------------------------------------------- write

const UpsertBudgetInput = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Id existente para atualizar; omitido = cria/atualiza pela chave (category_id, month).",
      ),
    category_id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe("Categoria do orçamento (id); null/omitido = orçamento geral."),
    month: BudgetMonth.describe("Mês YYYY-MM (ex.: 2026-12)."),
    amount_cents: z
      .number()
      .int()
      .positive()
      .describe("Valor do orçamento em centavos (> 0)."),
    note: z
      .string()
      .trim()
      .max(1_000)
      .nullable()
      .optional()
      .describe("Observação; omitida em update preserva a atual; null limpa."),
  })
  .strict();

function buildUpsertBudget(
  source: BudgetSource,
  options: BudgetWriteToolOptions,
): ToolDefinition {
  return buildWriteTool({
    name: "upsert_budget",
    title: "Criar ou atualizar orçamento mensal",
    description:
      "Cria ou atualiza um orçamento mensal na tabela budgets. Respeita o único (owner_id, category_id, month), tratando category_id null como orçamento geral: sem id, upsert pela chave (category_id, month) atualiza a linha existente sem duplicar; com id, atualiza aquela linha (categoria precisa ser do dono). amount_cents > 0 em centavos. Exige token scope write, idempotency_key e aceita dry_run.",
    schema: UpsertBudgetInput,
    ...(options.store ? { store: options.store } : {}),
    body: async (args, context: WriteBodyContext) => {
      const categoryId = args.category_id ?? null;
      const month = args.month;
      const ownerId = context.ownerId;

      let categoryName: string | null = null;
      if (categoryId !== null) {
        const category = await source.findCategory(ownerId, categoryId);
        if (!category) return fail(`Categoria ${categoryId} não encontrada.`);
        categoryName = category.name;
      }

      let existing: Budget | null = null;
      if (args.id !== undefined) {
        existing = await source.getBudget(ownerId, args.id);
        if (!existing) return fail(`Orçamento ${args.id} não encontrado.`);
        const clash = await source.findBudget(ownerId, categoryId, month);
        if (clash && clash.id !== existing.id) {
          return fail(
            `Já existe orçamento para ${labelFor(categoryId, categoryName)} em ${month} (id ${clash.id}).`,
          );
        }
      } else {
        existing = await source.findBudget(ownerId, categoryId, month);
      }

      const note = args.note === undefined ? (existing?.note ?? null) : args.note;
      const values: BudgetUpsertValues = {
        categoryId,
        month,
        amountCents: args.amount_cents,
        note,
      };

      if (context.dryRun) {
        const preview: Budget = {
          id: existing?.id ?? "preview",
          categoryId,
          categoryName,
          month,
          amountCents: values.amountCents,
          note,
        };
        return ok({
          dryRun: true,
          action: existing ? "update" : "create",
          budget: budgetView(preview),
        });
      }

      const saved = existing
        ? await source.updateBudget(ownerId, existing.id, values)
        : await source.insertBudget(ownerId, values);
      const budget: Budget = {
        ...saved,
        categoryId,
        categoryName,
        month,
        amountCents: values.amountCents,
        note,
      };
      return ok({
        action: existing ? "update" : "create",
        budget: budgetView(budget),
      });
    },
  });
}

export function buildBudgetWriteTools(
  source: BudgetSource,
  options: Omit<BudgetWriteToolOptions, "source"> = {},
): ToolDefinition[] {
  return [buildUpsertBudget(source, { ...options, source })];
}

/** Convenience: all 3 budget tools over one source. */
export function buildBudgetTools(
  source: BudgetSource,
  options: Omit<BudgetWriteToolOptions, "source"> = {},
): ToolDefinition[] {
  return [...buildBudgetReadTools(source), ...buildBudgetWriteTools(source, options)];
}

/** Exposed for tests that assert read-scope rejection with a custom context. */
export type BudgetToolContext = ToolContext;
