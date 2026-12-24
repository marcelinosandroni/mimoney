/**
 * Minimal in-memory fake of the Supabase service_role client used by the
 * MCP sources (`from(...).select/insert/update/delete/upsert`, `rpc`).
 *
 * It is NOT a full PostgREST emulator: it only implements the chain the
 * `src/lib/mcp/*-source.ts` files use, with NO implicit owner filtering —
 * a query only sees what its own `.eq("owner_id", ownerId)` filters select.
 * That is exactly what makes it a useful multi-tenant isolation probe: if a
 * source forgot to scope by owner, a second owner would see the first's rows.
 */

import { randomUUID } from "node:crypto";

export type Row = Record<string, unknown>;

export interface FakeDbError {
  code: string;
  message: string;
}

export interface FakeResult {
  data: unknown;
  error: FakeDbError | null;
}

type Filter = { col: string; value?: unknown; values?: unknown[]; negate?: boolean };

const UNIQUE_KEYS: Record<string, string[][]> = {
  mcp_tokens: [["token_hash"], ["id"]],
  mcp_idempotency: [["owner_id", "tool", "idempotency_key"], ["id"]],
  accounts: [["owner_id", "id"], ["owner_id", "name"], ["id"]],
  categories: [["owner_id", "id"], ["id"]],
  bills: [["owner_id", "id"]], // composite PK since multiuser_isolation migration
  transactions: [["owner_id", "external_hash"], ["id"]],
  transfers: [["id"]],
  audit_log: [["id"]],
  payroll_settings: [["owner_id", "id"]],
  import_batches: [["id"]],
  budgets: [["owner_id", "category_id", "month"]],
};

function matches(row: Row, filters: Filter[]): boolean {
  return filters.every((filter) => {
    const value = row[filter.col] ?? null;
    const base =
      filter.values !== undefined
        ? filter.values.includes(value)
        : value === (filter.value ?? null);
    return filter.negate ? !base : base;
  });
}

class FakeQuery implements PromiseLike<FakeResult> {
  private readonly table: string;
  private readonly db: Record<string, Row[]>;
  private action: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private payload: unknown = null;
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
  private readonly filters: Filter[] = [];
  private orderSpec: { col: string; ascending: boolean } | null = null;
  private rangeSpec: { from: number; to: number } | null = null;
  private limitN: number | null = null;
  private mode: "many" | "single" | "maybeSingle" = "many";
  private hasSelect = false;

  constructor(table: string, db: Record<string, Row[]>) {
    this.table = table;
    this.db = db;
  }

  private rows(): Row[] {
    if (!this.db[this.table]) this.db[this.table] = [];
    return this.db[this.table] as Row[];
  }

  select(_cols?: string): this {
    this.hasSelect = true;
    if (this.action === "select") {
      // keep action
    }
    return this;
  }

  insert(rows: unknown): this {
    this.action = "insert";
    this.payload = rows;
    return this;
  }

  update(patch: unknown): this {
    this.action = "update";
    this.payload = patch;
    return this;
  }

  delete(): this {
    this.action = "delete";
    return this;
  }

  upsert(
    row: unknown,
    opts: { onConflict?: string; ignoreDuplicates?: boolean } = {},
  ): this {
    this.action = "upsert";
    this.payload = row;
    this.upsertOpts = opts;
    return this;
  }

  eq(col: string, value: unknown): this {
    this.filters.push({ col, value });
    return this;
  }

  is(col: string, value: unknown): this {
    this.filters.push({ col, value });
    return this;
  }

  in(col: string, values: unknown[]): this {
    this.filters.push({ col, values });
    return this;
  }

  /** Only `not(col, "is", null)` is supported (used by import external_hash lookup). */
  not(col: string, operator: string, value: unknown): this {
    if (operator !== "is") {
      throw new Error(`fake-supabase: unsupported .not operator "${operator}"`);
    }
    this.filters.push({ col, value, negate: true });
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }): this {
    this.orderSpec = { col, ascending: opts?.ascending !== false };
    return this;
  }

  range(from: number, to: number): this {
    this.rangeSpec = { from, to };
    return this;
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  single(): this {
    this.mode = "single";
    return this;
  }

  maybeSingle(): this {
    this.mode = "maybeSingle";
    return this;
  }

  returns(): this {
    return this;
  }

  // biome-ignore lint/suspicious/noThenProperty: intentional thenable — mimics Supabase's awaitable query builder
  then<TResult1 = FakeResult, TResult2 = never>(
    onfulfilled?: ((value: FakeResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve()
      .then(() => this.execute())
      .then(onfulfilled, onrejected);
  }

  private conflict(
    table: string,
    candidate: Row,
    ignoreId?: unknown,
  ): FakeDbError | null {
    const keys = UNIQUE_KEYS[table] ?? [["id"]];
    for (const keyCols of keys) {
      if (keyCols.length === 1 && keyCols[0] === "id" && candidate.id === undefined)
        continue;
      if (
        keyCols.some((col) => candidate[col] === undefined || candidate[col] === null)
      ) {
        continue;
      }
      const hit = this.rows().find(
        (row) =>
          row !== ignoreId &&
          keyCols.every((col) => (row[col] ?? null) === (candidate[col] ?? null)),
      );
      if (hit) {
        return {
          code: "23505",
          message: `duplicate key value violates unique constraint (${keyCols.join(",")})`,
        };
      }
    }
    return null;
  }

  private prepareRow(input: Row): Row {
    const row: Row = { ...input };
    if (this.table === "audit_log") {
      row.id ??= this.rows().length + 1;
      row.ts ??= new Date().toISOString();
    } else {
      row.id ??= randomUUID();
    }
    if (this.table === "mcp_idempotency") {
      row.status ??= "pending";
      row.created_at ??= new Date().toISOString();
    }
    if (this.table === "import_batches") {
      row.created_at ??= new Date().toISOString();
    }
    return row;
  }

  private singleResult(rows: Row[]): FakeResult {
    if (this.mode === "single") {
      if (rows.length !== 1) {
        return {
          data: null,
          error: { code: "PGRST116", message: `expected 1 row, got ${rows.length}` },
        };
      }
      return { data: { ...(rows[0] as Row) }, error: null };
    }
    if (this.mode === "maybeSingle") {
      if (rows.length > 1) {
        return {
          data: null,
          error: { code: "PGRST116", message: `expected <=1 row, got ${rows.length}` },
        };
      }
      const only = rows[0];
      return { data: only ? { ...only } : null, error: null };
    }
    return { data: rows.map((row) => ({ ...row })), error: null };
  }

  private execute(): FakeResult {
    switch (this.action) {
      case "insert":
        return this.executeInsert();
      case "update":
        return this.executeUpdate();
      case "delete":
        return this.executeDelete();
      case "upsert":
        return this.executeUpsert();
      default:
        return this.executeSelect();
    }
  }

  private executeSelect(): FakeResult {
    let rows = this.rows().filter((row) => matches(row, this.filters));
    if (this.orderSpec) {
      const { col, ascending } = this.orderSpec;
      rows = [...rows].sort((a, b) => {
        const av = String(a[col] ?? "");
        const bv = String(b[col] ?? "");
        return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
      });
    }
    if (this.rangeSpec) {
      rows = rows.slice(this.rangeSpec.from, this.rangeSpec.to + 1);
    }
    if (this.limitN !== null) rows = rows.slice(0, this.limitN);
    return this.singleResult(rows);
  }

  private executeInsert(): FakeResult {
    const inputs = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
    const inserted: Row[] = [];
    for (const input of inputs) {
      const row = this.prepareRow(input);
      const conflict = this.conflict(this.table, row);
      if (conflict) return { data: null, error: conflict };
      this.rows().push(row);
      inserted.push(row);
    }
    if (!this.hasSelect) return { data: null, error: null };
    return this.singleResult(inserted);
  }

  private executeUpdate(): FakeResult {
    const patch = this.payload as Row;
    const updated = this.rows().filter((row) => matches(row, this.filters));
    for (const row of updated) Object.assign(row, patch);
    if (this.mode === "many") {
      return {
        data: this.hasSelect ? updated.map((row) => ({ ...row })) : null,
        error: null,
      };
    }
    return this.singleResult(updated);
  }

  private executeDelete(): FakeResult {
    const all = this.rows();
    const removed: Row[] = [];
    const kept: Row[] = [];
    for (const row of all) {
      if (matches(row, this.filters)) removed.push(row);
      else kept.push(row);
    }
    this.db[this.table] = kept;
    return {
      data: this.hasSelect ? removed.map((row) => ({ ...row })) : null,
      error: null,
    };
  }

  private executeUpsert(): FakeResult {
    const inputs = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
    const keyCols = (this.upsertOpts.onConflict ?? "id").split(",").map((s) => s.trim());
    for (const input of inputs) {
      const existing = this.rows().find((row) =>
        keyCols.every((col) => (row[col] ?? null) === (input[col] ?? null)),
      );
      if (existing) {
        if (!this.upsertOpts.ignoreDuplicates) Object.assign(existing, input);
        continue;
      }
      const row = this.prepareRow(input);
      this.rows().push(row);
    }
    return { data: null, error: null };
  }
}

export interface FakeSupabase {
  client: {
    from(table: string): FakeQuery;
    rpc(name: string, params?: Row): Promise<FakeResult>;
  };
  db: Record<string, Row[]>;
  reset(): void;
  seed(table: string, rows: Row[]): void;
}

function createFakeSupabase(): FakeSupabase {
  const db: Record<string, Row[]> = {};

  const client = {
    from(table: string): FakeQuery {
      return new FakeQuery(table, db);
    },
    async rpc(name: string, params: Row = {}): Promise<FakeResult> {
      const table = (t: string) => {
        if (!db[t]) db[t] = [];
        return db[t] as Row[];
      };
      if (name === "create_transfer") {
        const ownerId = params.p_owner_id;
        const from = table("accounts").find(
          (row) => row.owner_id === ownerId && row.id === params.p_from_account_id,
        );
        const to = table("accounts").find(
          (row) => row.owner_id === ownerId && row.id === params.p_to_account_id,
        );
        if (!from || !to) {
          return { data: null, error: { code: "23503", message: "account not found" } };
        }
        const header: Row = {
          id: randomUUID(),
          owner_id: ownerId,
          from_account_id: params.p_from_account_id,
          to_account_id: params.p_to_account_id,
          amount_cents: params.p_amount_cents,
          occurred_on: params.p_occurred_on,
          kind: params.p_kind ?? "internal",
          note: params.p_note ?? null,
        };
        table("transfers").push(header);
        const legBase = {
          owner_id: ownerId,
          transfer_id: header.id,
          amount_cents: params.p_amount_cents,
          occurred_on: params.p_occurred_on,
          description: "Transferência",
          detail: null,
          source: "manual",
          is_refund: false,
          category_id: null,
        };
        table("transactions").push(
          {
            id: randomUUID(),
            ...legBase,
            account_id: params.p_from_account_id,
            direction: "out",
          },
          {
            id: randomUUID(),
            ...legBase,
            account_id: params.p_to_account_id,
            direction: "in",
          },
        );
        return { data: [header], error: null };
      }
      if (name === "delete_transfer") {
        db.transfers = table("transfers").filter(
          (row) => row.id !== params.p_transfer_id,
        );
        db.transactions = table("transactions").filter(
          (row) => row.transfer_id !== params.p_transfer_id,
        );
        return { data: true, error: null };
      }
      return { data: null, error: { code: "42883", message: `unknown rpc ${name}` } };
    },
  };

  return {
    client,
    db,
    reset() {
      for (const key of Object.keys(db)) delete db[key];
    },
    seed(table: string, rows: Row[]) {
      if (!db[table]) db[table] = [];
      (db[table] as Row[]).push(...rows.map((row) => ({ ...row })));
    },
  };
}

/** Process-wide singleton mocked in place of `@/lib/server/supabase/admin`. */
export const fakeSupabase = createFakeSupabase();
