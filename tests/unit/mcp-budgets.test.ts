/**
 * MIMONEY-MCP-03 — budget tools (`get_budget`, `list_budgets`, `upsert_budget`)
 * running the real tool definitions over an in-memory `BudgetSource`:
 *   - upsert category budget for 2026-12 -> get_budget/list_budgets return it;
 *   - same (owner, category, month) upserts update in place (no duplicate);
 *   - general budget (category_id null) is a distinct row from category budgets;
 *   - owner B never reads/writes owner A budgets (and vice-versa);
 *   - dry_run persists nothing and never consumes the idempotency key;
 *   - same idempotency_key + payload replays; different payload -> 409;
 *   - read tokens get 403 on upsert_budget.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryIdempotencyStore } from "@/lib/mcp/idempotency";
import {
  clearToolRegistry,
  findTool,
  listToolsForScope,
  registerTool,
  type ToolContext,
} from "@/lib/mcp/registry";
import {
  type Budget,
  type BudgetListFilter,
  type BudgetSource,
  type BudgetUpsertValues,
  buildBudgetTools,
} from "@/lib/mcp/tools/budgets";

const OWNER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const OWNER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const TOKEN = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";

const CTX_A: ToolContext = {
  tokenId: TOKEN,
  ownerId: OWNER_A,
  scope: "write",
  tokenName: "dev-test",
};
const CTX_B: ToolContext = { ...CTX_A, ownerId: OWNER_B };
const READ_CTX: ToolContext = { ...CTX_A, scope: "read" };

interface StoredBudget extends Budget {
  ownerId: string;
}

class MemoryBudgetSource implements BudgetSource {
  rows: StoredBudget[] = [];
  categories: { ownerId: string; id: string; name: string }[] = [
    { ownerId: OWNER_A, id: "cat-a1", name: "Mercado A" },
    { ownerId: OWNER_A, id: "cat-a2", name: "Lazer A" },
    { ownerId: OWNER_B, id: "cat-b1", name: "Lazer B" },
  ];
  private seq = 0;

  async listBudgets(ownerId: string, filter: BudgetListFilter): Promise<Budget[]> {
    return this.rows
      .filter((row) => row.ownerId === ownerId)
      .filter((row) => (filter.month === undefined ? true : row.month === filter.month))
      .filter((row) => {
        if (filter.categoryId === undefined) return true;
        if (filter.categoryId === null) return row.categoryId === null;
        return row.categoryId === filter.categoryId;
      })
      .sort((a, b) => b.month.localeCompare(a.month))
      .map((row) => ({ ...row }));
  }

  async getBudget(ownerId: string, id: string): Promise<Budget | null> {
    const row = this.rows.find(
      (candidate) => candidate.ownerId === ownerId && candidate.id === id,
    );
    return row ? { ...row } : null;
  }

  async findBudget(
    ownerId: string,
    categoryId: string | null,
    month: string,
  ): Promise<Budget | null> {
    const row = this.rows.find(
      (candidate) =>
        candidate.ownerId === ownerId &&
        candidate.categoryId === categoryId &&
        candidate.month === month,
    );
    return row ? { ...row } : null;
  }

  async findCategory(ownerId: string, categoryId: string) {
    const found = this.categories.find(
      (category) => category.ownerId === ownerId && category.id === categoryId,
    );
    return found ? { id: found.id, name: found.name } : null;
  }

  private categoryName(ownerId: string, categoryId: string | null): string | null {
    if (categoryId === null) return null;
    return (
      this.categories.find(
        (category) => category.ownerId === ownerId && category.id === categoryId,
      )?.name ?? null
    );
  }

  async insertBudget(ownerId: string, values: BudgetUpsertValues): Promise<Budget> {
    const clash = await this.findBudget(ownerId, values.categoryId, values.month);
    if (clash) throw new Error("unique(owner_id, category_id, month) violated");
    this.seq += 1;
    const row: StoredBudget = {
      ownerId,
      id: `budget-${this.seq}`,
      categoryId: values.categoryId,
      categoryName: this.categoryName(ownerId, values.categoryId),
      month: values.month,
      amountCents: values.amountCents,
      note: values.note,
    };
    this.rows.push(row);
    return { ...row };
  }

  async updateBudget(
    ownerId: string,
    id: string,
    values: BudgetUpsertValues,
  ): Promise<Budget> {
    const row = this.rows.find(
      (candidate) => candidate.ownerId === ownerId && candidate.id === id,
    );
    if (!row) throw new Error("budget not found");
    const clash = this.rows.find(
      (candidate) =>
        candidate.ownerId === ownerId &&
        candidate.id !== id &&
        candidate.categoryId === values.categoryId &&
        candidate.month === values.month,
    );
    if (clash) throw new Error("unique(owner_id, category_id, month) violated");
    row.categoryId = values.categoryId;
    row.categoryName = this.categoryName(ownerId, values.categoryId);
    row.month = values.month;
    row.amountCents = values.amountCents;
    row.note = values.note;
    return { ...row };
  }
}

let source: MemoryBudgetSource;

async function callTool(
  name: string,
  input: Record<string, unknown>,
  context: ToolContext = CTX_A,
): Promise<{ result: CallToolResult; payload: Record<string, unknown> }> {
  const tool = findTool(name);
  if (!tool) throw new Error(`missing tool ${name}`);
  const result = await tool.handler(input, context);
  let payload: Record<string, unknown> = {};
  if (!result.isError && result.structuredContent) {
    payload = result.structuredContent as Record<string, unknown>;
  }
  return { result, payload };
}

function textOf(result: CallToolResult): string {
  const first = result.content.find((item) => item.type === "text");
  return first && first.type === "text" ? first.text : "";
}

async function upsert(
  args: Record<string, unknown>,
  key: string,
  context: ToolContext = CTX_A,
  dryRun?: boolean,
) {
  return callTool(
    "upsert_budget",
    {
      ...args,
      idempotency_key: key,
      ...(dryRun === undefined ? {} : { dry_run: dryRun }),
    },
    context,
  );
}

beforeEach(() => {
  source = new MemoryBudgetSource();
  clearToolRegistry();
  for (const tool of buildBudgetTools(source, {
    store: createMemoryIdempotencyStore(),
  })) {
    registerTool(tool);
  }
});

describe("MCP budget tools — registry", () => {
  it("registers get_budget/list_budgets as read and upsert_budget as write", () => {
    expect(listToolsForScope("read").map((tool) => tool.name)).toEqual([
      "get_budget",
      "list_budgets",
    ]);
    expect(listToolsForScope("write").map((tool) => tool.name)).toContain(
      "upsert_budget",
    );
    expect(findTool("upsert_budget")?.scope).toBe("write");
  });
});

describe("upsert_budget + get_budget + list_budgets", () => {
  it("category budget in 2026-12 is returned by get_budget by month+category and by id", async () => {
    const up = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 50_000 },
      "budget-key-0001",
    );
    expect(up.result.isError).toBeFalsy();
    const budget = up.payload.budget as Record<string, unknown>;
    expect(budget.month).toBe("2026-12");
    expect(budget.amountCents).toBe(50_000);
    expect(budget.categoryName).toBe("Mercado A");
    expect(budget.id).toBeTypeOf("string");
    expect(source.rows).toHaveLength(1);
    expect(source.rows[0]?.ownerId).toBe(OWNER_A);

    const byMonth = await callTool("get_budget", {
      month: "2026-12",
      category_id: "cat-a1",
    });
    expect(byMonth.result.isError).toBeFalsy();
    expect((byMonth.payload.budget as Record<string, unknown>).id).toBe(budget.id);
    expect((byMonth.payload.budget as Record<string, unknown>).amountCents).toBe(50_000);

    const byId = await callTool("get_budget", { id: budget.id });
    expect(byId.result.isError).toBeFalsy();
    expect((byId.payload.budget as Record<string, unknown>).id).toBe(budget.id);

    const list = await callTool("list_budgets", { month: "2026-12" });
    expect(list.result.isError).toBeFalsy();
    expect(list.payload.count).toBe(1);
    const listById = await callTool("list_budgets", { category_id: "cat-a1" });
    expect(listById.payload.count).toBe(1);

    // missing category filter mismatch -> not found
    const missing = await callTool("get_budget", {
      month: "2026-12",
      category_id: "cat-a2",
    });
    expect(missing.result.isError).toBe(true);
    expect(textOf(missing.result)).toContain("não encontrado");
  });

  it("upserting the same (owner, category, month) updates in place without duplicating", async () => {
    const first = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 50_000, note: "inicial" },
      "budget-key-0002",
    );
    const firstId = (first.payload.budget as { id: string }).id;

    const second = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 75_000 },
      "budget-key-0003",
    );
    expect(second.result.isError).toBeFalsy();
    expect(second.payload.action).toBe("update");
    const secondBudget = second.payload.budget as Record<string, unknown>;
    expect(secondBudget.id).toBe(firstId);
    expect(secondBudget.amountCents).toBe(75_000);
    expect(secondBudget.note).toBe("inicial"); // omitted note preserves existing
    expect(source.rows).toHaveLength(1);

    const got = await callTool("get_budget", { month: "2026-12", category_id: "cat-a1" });
    expect((got.payload.budget as Record<string, unknown>).amountCents).toBe(75_000);
  });

  it("treats category_id null as a separate general budget", async () => {
    await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 50_000 },
      "budget-key-0004",
    );
    const general = await upsert(
      { month: "2026-12", amount_cents: 200_000 },
      "budget-key-0005",
    );
    expect(general.result.isError).toBeFalsy();
    expect(general.payload.action).toBe("create");
    expect((general.payload.budget as Record<string, unknown>).categoryId).toBeNull();
    expect((general.payload.budget as Record<string, unknown>).categoryName).toBeNull();
    expect(source.rows).toHaveLength(2);

    // second upsert of general updates the same row
    const general2 = await upsert(
      { category_id: null, month: "2026-12", amount_cents: 210_000 },
      "budget-key-0006",
    );
    expect(general2.payload.action).toBe("update");
    expect((general2.payload.budget as Record<string, unknown>).id).toBe(
      (general.payload.budget as { id: string }).id,
    );
    expect(source.rows).toHaveLength(2);

    const onlyGeneral = await callTool("list_budgets", {
      month: "2026-12",
      category_id: null,
    });
    expect(onlyGeneral.payload.count).toBe(1);
    expect(
      (onlyGeneral.payload.budgets as { categoryId: string | null }[])[0]?.categoryId,
    ).toBeNull();

    const all = await callTool("list_budgets", { month: "2026-12" });
    expect(all.payload.count).toBe(2);

    const gotGeneral = await callTool("get_budget", { month: "2026-12" });
    expect(gotGeneral.result.isError).toBeFalsy();
    expect((gotGeneral.payload.budget as Record<string, unknown>).amountCents).toBe(
      210_000,
    );
  });

  it("updates by id and refuses moving onto an occupied (category, month)", async () => {
    const first = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 10_000 },
      "budget-key-0007",
    );
    const second = await upsert(
      { category_id: "cat-a2", month: "2026-12", amount_cents: 20_000 },
      "budget-key-0008",
    );
    const firstId = (first.payload.budget as { id: string }).id;
    const secondId = (second.payload.budget as { id: string }).id;

    const moved = await upsert(
      { id: firstId, category_id: "cat-a1", month: "2027-01", amount_cents: 15_000 },
      "budget-key-0009",
    );
    expect(moved.result.isError).toBeFalsy();
    expect(moved.payload.action).toBe("update");
    expect((moved.payload.budget as Record<string, unknown>).month).toBe("2027-01");

    const clash = await upsert(
      { id: firstId, category_id: "cat-a2", month: "2026-12", amount_cents: 99_000 },
      "budget-key-0010",
    );
    expect(clash.result.isError).toBe(true);
    expect(textOf(clash.result)).toContain("Já existe orçamento");
    expect((await callTool("get_budget", { id: secondId })).payload.budget).toMatchObject(
      {
        amountCents: 20_000,
      },
    );
  });

  it("rejects invalid input (month format, non-positive amount, unknown category, unknown id)", async () => {
    const badMonth = await upsert(
      { month: "2026-13", amount_cents: 100 },
      "budget-key-0011",
    );
    expect(badMonth.result.isError).toBe(true);
    expect(textOf(badMonth.result)).toContain("Parâmetros inválidos");

    const notMonth = await upsert(
      { month: "2026-12-01", amount_cents: 100 },
      "budget-key-0012",
    );
    expect(notMonth.result.isError).toBe(true);

    const zero = await upsert({ month: "2026-12", amount_cents: 0 }, "budget-key-0013");
    expect(zero.result.isError).toBe(true);

    const unknownCat = await upsert(
      { category_id: "cat-nope", month: "2026-12", amount_cents: 100 },
      "budget-key-0014",
    );
    expect(unknownCat.result.isError).toBe(true);
    expect(textOf(unknownCat.result)).toContain("não encontrada");

    const unknownId = await upsert(
      { id: "budget-nope", month: "2026-12", amount_cents: 100 },
      "budget-key-0015",
    );
    expect(unknownId.result.isError).toBe(true);
    expect(textOf(unknownId.result)).toContain("não encontrado");

    expect(source.rows).toHaveLength(0);
  });
});

describe("ownership isolation", () => {
  it("A and B never see or mutate each other's budgets or categories", async () => {
    const aBudget = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 50_000 },
      "owner-a-budget-0001",
      CTX_A,
    );
    const aId = (aBudget.payload.budget as { id: string }).id;

    const bList = await callTool("list_budgets", { month: "2026-12" }, CTX_B);
    expect(bList.payload.count).toBe(0);
    const bGetByMonth = await callTool(
      "get_budget",
      { month: "2026-12", category_id: "cat-a1" },
      CTX_B,
    );
    expect(bGetByMonth.result.isError).toBe(true);
    const bGetById = await callTool("get_budget", { id: aId }, CTX_B);
    expect(bGetById.result.isError).toBe(true);

    // B cannot use A's category or overwrite A's id
    const bUpsertA = await upsert(
      { id: aId, category_id: "cat-a1", month: "2026-12", amount_cents: 1 },
      "owner-b-budget-0001",
      CTX_B,
    );
    expect(bUpsertA.result.isError).toBe(true);
    const aAfter = source.rows.find((row) => row.id === aId);
    expect(aAfter?.amountCents).toBe(50_000);
    expect(aAfter?.ownerId).toBe(OWNER_A);

    // B's own budget is invisible to A
    const bBudget = await upsert(
      { category_id: "cat-b1", month: "2026-12", amount_cents: 30_000 },
      "owner-b-budget-0002",
      CTX_B,
    );
    expect(bBudget.result.isError).toBeFalsy();
    const aList = await callTool("list_budgets", {}, CTX_A);
    expect(aList.payload.count).toBe(1);
    expect(JSON.stringify(aList.payload)).toContain(aId);
    expect(JSON.stringify(aList.payload)).not.toContain(
      (bBudget.payload.budget as { id: string }).id,
    );
  });
});

describe("dry_run, idempotency and scope", () => {
  it("dry_run:true previews and persists nothing (nor the idempotency claim)", async () => {
    const preview = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 50_000 },
      "budget-dry-key-0001",
      CTX_A,
      true,
    );
    expect(preview.result.isError).toBeFalsy();
    expect(preview.payload.dryRun).toBe(true);
    expect(preview.payload.action).toBe("create");
    expect(source.rows).toHaveLength(0);
    expect((await callTool("list_budgets", {})).payload.count).toBe(0);

    // Same key and a different payload now runs for real: dry_run left no claim
    const real = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 77_000 },
      "budget-dry-key-0001",
      CTX_A,
    );
    expect(real.result.isError).toBeFalsy();
    expect(real.payload.action).toBe("create");
    expect(source.rows).toHaveLength(1);
    expect(source.rows[0]?.amountCents).toBe(77_000);

    // dry_run on an existing budget previews update but does not modify it
    const dryUpdate = await upsert(
      { category_id: "cat-a1", month: "2026-12", amount_cents: 1 },
      "budget-dry-key-0002",
      CTX_A,
      true,
    );
    expect(dryUpdate.payload.dryRun).toBe(true);
    expect(dryUpdate.payload.action).toBe("update");
    expect(source.rows[0]?.amountCents).toBe(77_000);
  });

  it("same idempotency_key + same payload replays; different payload -> 409", async () => {
    const args = { category_id: "cat-a1", month: "2026-12", amount_cents: 50_000 };
    const first = await upsert(args, "budget-idem-key-0001");
    expect(first.result.isError).toBeFalsy();

    const replay = await upsert(args, "budget-idem-key-0001");
    expect(replay.result.isError).toBeFalsy();
    expect(replay.payload).toEqual(first.payload);
    expect(source.rows).toHaveLength(1);

    const conflict = await upsert(
      { ...args, amount_cents: 90_000 },
      "budget-idem-key-0001",
    );
    expect(conflict.result.isError).toBe(true);
    expect(textOf(conflict.result)).toContain("409 Conflict");
    expect(source.rows).toHaveLength(1);
    expect(source.rows[0]?.amountCents).toBe(50_000);
  });

  it("read scope cannot call upsert_budget and missing idempotency_key fails", async () => {
    const forbidden = await callTool(
      "upsert_budget",
      { month: "2026-12", amount_cents: 1000, idempotency_key: "budget-scope-key-0001" },
      READ_CTX,
    );
    expect(forbidden.result.isError).toBe(true);
    expect(textOf(forbidden.result)).toContain("403 Forbidden");
    expect(source.rows).toHaveLength(0);

    const noKey = await callTool("upsert_budget", {
      month: "2026-12",
      amount_cents: 1000,
    });
    expect(noKey.result.isError).toBe(true);
    expect(source.rows).toHaveLength(0);

    // read tools remain usable with read scope
    const read = await callTool("list_budgets", {}, READ_CTX);
    expect(read.result.isError).toBeFalsy();
  });
});
