/**
 * MCP write idempotency — pure contract, canonical payload hash and in-memory
 * store (TASK-4.1, plan §6.2).
 *
 * No I/O here: `write.ts` wires this contract into the tool wrapper and
 * `idempotency-sink.ts` provides the Supabase-backed store.
 *
 * Rules:
 *   - `idempotency_key` is mandatory on write tools (string 8..128 chars after
 *     trim); scoped per (owner, tool).
 *   - `request_hash = sha256(canonicalJson(args))` where `args` are the parsed
 *     domain args WITHOUT the envelope keys (`idempotency_key`, `dry_run`).
 *     Canonical JSON sorts object keys recursively, so key order never changes
 *     the hash.
 *   - First call claims the key (`pending`); success completes it (`done`) with
 *     the exact CallToolResult; failures release the claim so a retry runs.
 *   - Same key + same hash while `done` replays the stored result; different
 *     hash (or `pending`) is a 409 conflict.
 */

import { createHash } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const IDEMPOTENCY_KEY_MIN = 8;
export const IDEMPOTENCY_KEY_MAX = 128;
export const ENVELOPE_REQUIRED_MESSAGE = `idempotency_key obrigatório (string de ${IDEMPOTENCY_KEY_MIN} a ${IDEMPOTENCY_KEY_MAX} caracteres)`;
export const ENVELOPE_KEYS = ["idempotency_key", "dry_run"] as const;

/** JSON-RPC error code used when a write envelope is missing/invalid (HTTP 400). */
export const INVALID_ENVELOPE_ERROR_CODE = -32602;

/** JSON-RPC error code used when a write key is reused with a different payload. */
export const IDEMPOTENCY_CONFLICT_ERROR_CODE = -32009;

export type IdempotencyStatus = "pending" | "done";

export interface IdempotencyRecord {
  id: string;
  tool: string;
  idempotencyKey: string;
  requestHash: string;
  status: IdempotencyStatus;
  result: CallToolResult | null;
  createdAt: string;
}

export interface ClaimInput {
  ownerId: string;
  tokenId: string;
  tool: string;
  idempotencyKey: string;
  requestHash: string;
}

export type ClaimResult =
  | { kind: "claimed"; id: string }
  | { kind: "exists"; record: IdempotencyRecord };

/** Storage boundary for write idempotency. */
export interface IdempotencyStore {
  find(ownerId: string, tool: string, key: string): Promise<IdempotencyRecord | null>;
  /** Inserts a `pending` claim; unique violation becomes `{kind:"exists"}`. */
  claim(input: ClaimInput): Promise<ClaimResult>;
  /** Marks a pending claim `done` with the exact tool result. */
  complete(id: string, result: CallToolResult): Promise<void>;
  /** Deletes a pending claim (failed tool call) so the key can be retried. */
  release(id: string): Promise<void>;
}

export type ParsedWriteEnvelope =
  | {
      ok: true;
      /** Normalized (trimmed) idempotency key. */
      key: string;
      dryRun: boolean;
      /** Raw args with the envelope keys removed. */
      args: Record<string, unknown>;
    }
  | { ok: false; message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extracts and validates the write envelope from raw tool input.
 * Returns the args WITHOUT `idempotency_key` / `dry_run` for hashing.
 */
export function extractWriteEnvelope(input: unknown): ParsedWriteEnvelope {
  if (!isPlainObject(input)) {
    return { ok: false, message: ENVELOPE_REQUIRED_MESSAGE };
  }
  const rawKey = input.idempotency_key;
  if (typeof rawKey !== "string") {
    return { ok: false, message: ENVELOPE_REQUIRED_MESSAGE };
  }
  const key = rawKey.trim();
  if (key.length === 0) {
    return { ok: false, message: ENVELOPE_REQUIRED_MESSAGE };
  }
  if (key.length < IDEMPOTENCY_KEY_MIN || key.length > IDEMPOTENCY_KEY_MAX) {
    return {
      ok: false,
      message: `idempotency_key deve ter entre ${IDEMPOTENCY_KEY_MIN} e ${IDEMPOTENCY_KEY_MAX} caracteres (recebido ${key.length})`,
    };
  }
  const rawDryRun = input.dry_run;
  if (rawDryRun !== undefined && typeof rawDryRun !== "boolean") {
    return { ok: false, message: "dry_run deve ser booleano" };
  }
  const args: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input)) {
    if (name === "idempotency_key" || name === "dry_run") continue;
    args[name] = value;
  }
  return { ok: true, key, dryRun: rawDryRun === true, args };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined) continue;
      out[key] = canonicalize(item);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: recursively sorted object keys, undefined omitted. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** sha256 hex of the canonical JSON of the domain args. */
export function hashPayload(args: unknown): string {
  return createHash("sha256").update(canonicalJson(args), "utf8").digest("hex");
}

/** Normalizes a stored JSON result into a CallToolResult. */
export function parseStoredResult(value: unknown): CallToolResult | null {
  if (!isPlainObject(value)) return null;
  if (!Array.isArray(value.content)) return null;
  return value as unknown as CallToolResult;
}

/**
 * In-memory store for unit tests and local experiments. Mirrors the Supabase
 * store semantics: unique (owner, tool, key), pending -> done lifecycle.
 */
export function createMemoryIdempotencyStore(): IdempotencyStore & {
  rows(): IdempotencyRecord[];
} {
  const byId = new Map<string, IdempotencyRecord>();
  let seq = 0;
  const owners = new Map<string, string>();

  return {
    rows: () => [...byId.values()],
    async find(ownerId, tool, key) {
      for (const [id, record] of byId) {
        if (
          record.tool === tool &&
          record.idempotencyKey === key &&
          owners.get(id) === ownerId
        ) {
          return { ...record };
        }
      }
      return null;
    },
    async claim(input) {
      for (const [id, record] of byId) {
        if (
          owners.get(id) === input.ownerId &&
          record.tool === input.tool &&
          record.idempotencyKey === input.idempotencyKey
        ) {
          return { kind: "exists", record: { ...record } };
        }
      }
      const id = `mem-${++seq}`;
      byId.set(id, {
        id,
        tool: input.tool,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        status: "pending",
        result: null,
        createdAt: new Date().toISOString(),
      });
      owners.set(id, input.ownerId);
      return { kind: "claimed", id };
    },
    async complete(id, result) {
      const record = byId.get(id);
      if (!record) return;
      byId.set(id, { ...record, status: "done", result });
    },
    async release(id) {
      byId.delete(id);
      owners.delete(id);
    },
  };
}
