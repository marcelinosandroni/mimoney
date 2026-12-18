/**
 * MCP write-tool infrastructure (TASK-4.1, plan §6.1 / §6.2).
 *
 * `buildWriteTool` wraps a domain body with the full write contract:
 *   1. scope: requires `write` (or `admin`) — a `read` token gets a 403-style
 *      error before validation or execution;
 *   2. envelope: `idempotency_key` mandatory (string 8..128 chars after trim)
 *      and `dry_run` optional boolean (strict zod schema, unknown keys fail);
 *   3. dry_run: body runs with `{dryRun:true}` and returns a preview; the
 *      idempotency store is NEVER touched (0 rows persisted);
 *   4. idempotency: claims the key in `mcp_idempotency` before executing;
 *      same key + same canonical payload replays the stored CallToolResult;
 *      same key + different payload is a 409 Conflict; failed results release
 *      the claim so a corrected retry can run;
 *   5. audit: the dispatcher wrapper in `registry.ts` writes ONE `audit_log`
 *      row per call (dry_run included) — this wrapper only returns results.
 *
 * `findWriteIdempotencyConflict` is the pure HTTP preflight used by
 * `handler.ts` to answer a conflicting key with HTTP 409 (JSON-RPC error)
 * before the SDK transport runs. Both preflight and wrapper hash the PARSED
 * domain args (envelope removed) with `hashPayload`, so they always agree.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  extractWriteEnvelope,
  hashPayload,
  IDEMPOTENCY_CONFLICT_ERROR_CODE,
  IDEMPOTENCY_KEY_MAX,
  IDEMPOTENCY_KEY_MIN,
  type IdempotencyRecord,
  type IdempotencyStore,
  INVALID_ENVELOPE_ERROR_CODE,
} from "./idempotency";
import {
  findTool,
  type ToolContext,
  type ToolDefinition,
  type ToolInputSchema,
  type WriteToolMeta,
} from "./registry";
import { type McpScope, scopeAllows } from "./scopes";

export const CONFLICT_STATUS = 409;

export function forbiddenResult(toolName: string, scope: McpScope): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `403 Forbidden: token scope '${scope}' cannot call write tool '${toolName}'`,
      },
    ],
  };
}

export function conflictResult(toolName: string, key: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `409 Conflict: idempotency_key '${key}' já foi usada em ${toolName} com payload diferente`,
      },
    ],
  };
}

function pendingConflictResult(toolName: string, key: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `409 Conflict: idempotency_key '${key}' está em execução em ${toolName}`,
      },
    ],
  };
}

function validationResult(toolName: string, message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: message || `Parâmetros inválidos para ${toolName}` }],
  };
}

function failureResult(toolName: string, error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text", text: `${toolName} falhou: ${message}` }],
  };
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(raiz)"}: ${issue.message}`)
    .join("; ");
}

export interface WriteBodyContext {
  toolName: string;
  ownerId: string;
  tokenId: string;
  /** True = validate + compute preview only; the body MUST NOT persist. */
  dryRun: boolean;
}

export interface WriteToolOptions<Shape extends z.ZodRawShape> {
  name: string;
  title?: string;
  description: string;
  /** Domain args schema WITHOUT the write envelope (envelope is added here). */
  schema: z.ZodObject<Shape>;
  /** Domain body: validates/computes and (when !dryRun) persists the write. */
  body: (
    args: z.output<z.ZodObject<Shape>>,
    context: WriteBodyContext,
  ) => Promise<CallToolResult>;
  /** Injected store (unit tests / local experiments). */
  store?: IdempotencyStore;
}

function toInputSchema(schema: z.ZodType): ToolInputSchema {
  const json = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  delete json.$schema;
  return json as unknown as ToolInputSchema;
}

async function defaultStore(): Promise<IdempotencyStore> {
  const mod = await import("./idempotency-sink");
  return mod.getSupabaseIdempotencyStore();
}

const ENVELOPE_SHAPE = {
  idempotency_key: z
    .string()
    .trim()
    .min(IDEMPOTENCY_KEY_MIN)
    .max(IDEMPOTENCY_KEY_MAX)
    .describe(
      `Chave de idempotência obrigatória (string de ${IDEMPOTENCY_KEY_MIN} a ${IDEMPOTENCY_KEY_MAX} caracteres; retry com a mesma chave não duplica).`,
    ),
  dry_run: z
    .boolean()
    .optional()
    .describe("Se true, valida e devolve a prévia sem persistir nada."),
};

export function buildWriteTool<Shape extends z.ZodRawShape>(
  options: WriteToolOptions<Shape>,
): ToolDefinition {
  const fullSchema = options.schema.extend(ENVELOPE_SHAPE).strict();

  const writeMeta: WriteToolMeta = {
    parseArgs(input: unknown) {
      const parsed = fullSchema.safeParse(input);
      if (!parsed.success) return { ok: false };
      const {
        idempotency_key: _key,
        dry_run: _dryRun,
        ...args
      } = parsed.data as Record<string, unknown>;
      return { ok: true, args };
    },
  };

  return {
    name: options.name,
    ...(options.title ? { title: options.title } : {}),
    description: options.description,
    scope: "write",
    inputSchema: toInputSchema(fullSchema),
    write: writeMeta,
    handler: async (input, context) => {
      if (!scopeAllows(context.scope, "write")) {
        return forbiddenResult(options.name, context.scope);
      }

      const parsed = fullSchema.safeParse(input);
      if (!parsed.success) {
        const raw = extractWriteEnvelope(input);
        const envelopeMessage = raw.ok ? null : raw.message;
        const message = envelopeMessage
          ? `Parâmetros inválidos para ${options.name}: ${envelopeMessage}`
          : `Parâmetros inválidos para ${options.name}: ${describeIssues(parsed.error)}`;
        return validationResult(options.name, message);
      }

      const {
        idempotency_key: rawKey,
        dry_run,
        ...args
      } = parsed.data as Record<string, unknown>;
      const key = String(rawKey).trim();
      const dryRun = dry_run === true;
      const bodyContext: WriteBodyContext = {
        toolName: options.name,
        ownerId: context.ownerId,
        tokenId: context.tokenId,
        dryRun,
      };

      if (dryRun) {
        try {
          return await options.body(args as z.output<z.ZodObject<Shape>>, bodyContext);
        } catch (error) {
          return failureResult(options.name, error);
        }
      }

      const requestHash = hashPayload(args);
      let store: IdempotencyStore;
      try {
        store = options.store ?? (await defaultStore());
      } catch (error) {
        return failureResult(options.name, error);
      }

      let claim: Awaited<ReturnType<IdempotencyStore["claim"]>>;
      try {
        claim = await store.claim({
          ownerId: context.ownerId,
          tokenId: context.tokenId,
          tool: options.name,
          idempotencyKey: key,
          requestHash,
        });
      } catch (error) {
        return failureResult(options.name, error);
      }

      if (claim.kind === "exists") {
        if (claim.record.requestHash !== requestHash) {
          return conflictResult(options.name, key);
        }
        if (claim.record.status === "pending") {
          return pendingConflictResult(options.name, key);
        }
        const stored = claim.record.result;
        if (!stored) {
          // Defensive: a `done` row without result cannot happen (DB check),
          // but never re-execute a write on corrupted state.
          return validationResult(
            options.name,
            `${options.name} falhou: resultado idempotente ausente para '${key}'`,
          );
        }
        return stored;
      }

      let result: CallToolResult;
      try {
        result = await options.body(args as z.output<z.ZodObject<Shape>>, bodyContext);
      } catch (error) {
        try {
          await store.release(claim.id);
        } catch (releaseError) {
          console.error(
            `mcp idempotency: release failed for ${options.name}: ${
              releaseError instanceof Error ? releaseError.message : String(releaseError)
            }`,
          );
        }
        return failureResult(options.name, error);
      }

      if (result.isError === true) {
        try {
          await store.release(claim.id);
        } catch (releaseError) {
          console.error(
            `mcp idempotency: release failed for ${options.name}: ${
              releaseError instanceof Error ? releaseError.message : String(releaseError)
            }`,
          );
        }
        return result;
      }

      try {
        await store.complete(claim.id, result);
      } catch (completeError) {
        // The write already succeeded; log but still return the result. A
        // retry will see the pending claim and answer 409 rather than duplicate.
        console.error(
          `mcp idempotency: complete failed for ${options.name}: ${
            completeError instanceof Error ? completeError.message : String(completeError)
          }`,
        );
      }
      return result;
    },
  };
}

// ------------------------------------------------------------------ preflight

interface ParsedMessage {
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function parseMessages(parsed: unknown): ParsedMessage[] {
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.filter(
    (item): item is ParsedMessage => typeof item === "object" && item !== null,
  );
}

export type IdempotencyLookup = (
  ownerId: string,
  tool: string,
  key: string,
) => Promise<Pick<IdempotencyRecord, "requestHash" | "status"> | null>;

/**
 * Pure HTTP preflight: returns JSON-RPC `-32602` errors for `tools/call` on a
 * write tool whose envelope is missing/invalid (`idempotency_key` not a string
 * of 8..128 chars, or a non-boolean `dry_run`), so `handler.ts` answers HTTP
 * 400 before the transport runs. Read tokens are skipped (scope 403 is
 * answered earlier); read tools are unaffected. Returns null when valid.
 */
export function findWriteEnvelopeErrors(
  parsedBody: unknown,
  token: { ownerId: string; scope: McpScope },
): Record<string, unknown> | Record<string, unknown>[] | null {
  const errors: Record<string, unknown>[] = [];

  for (const message of parseMessages(parsedBody)) {
    if (message.method !== "tools/call") continue;
    const params = message.params;
    if (typeof params !== "object" || params === null) continue;
    const { name, arguments: rawArgs } = params as {
      name?: unknown;
      arguments?: unknown;
    };
    if (typeof name !== "string") continue;
    const tool = findTool(name);
    if (!tool?.write || tool.scope !== "write") continue;
    if (!scopeAllows(token.scope, "write")) continue;

    const envelope = extractWriteEnvelope(rawArgs ?? {});
    if (envelope.ok) continue;
    errors.push({
      jsonrpc: "2.0",
      id: message.id ?? null,
      error: {
        code: INVALID_ENVELOPE_ERROR_CODE,
        message: `Parâmetros inválidos para ${tool.name}: ${envelope.message}`,
      },
    });
  }

  if (errors.length === 0) return null;
  return Array.isArray(parsedBody) ? errors : (errors[0] ?? null);
}

/**
 * Pure HTTP preflight: returns the JSON-RPC conflict error(s) for any
 * `tools/call` on a write tool whose `idempotency_key` already exists with a
 * different payload (or is still pending), so `handler.ts` can answer HTTP
 * 409. Returns null when every write call is fresh, replayed or dry_run.
 * Missing/invalid envelopes are ignored here — they are answered with HTTP
 * 400 by `findWriteEnvelopeErrors`, and the wrapper re-validates too.
 */
export async function findWriteIdempotencyConflict(
  parsedBody: unknown,
  token: { ownerId: string; scope: McpScope },
  lookup: IdempotencyLookup,
): Promise<Record<string, unknown> | Record<string, unknown>[] | null> {
  const errors: Record<string, unknown>[] = [];

  for (const message of parseMessages(parsedBody)) {
    if (message.method !== "tools/call") continue;
    const params = message.params;
    if (typeof params !== "object" || params === null) continue;
    const { name, arguments: rawArgs } = params as {
      name?: unknown;
      arguments?: unknown;
    };
    if (typeof name !== "string") continue;
    const tool = findTool(name);
    if (!tool?.write || tool.scope !== "write") continue;
    if (!scopeAllows(token.scope, "write")) continue;

    const envelope = extractWriteEnvelope(rawArgs ?? {});
    if (!envelope.ok || envelope.dryRun) continue;

    const parsedArgs = tool.write.parseArgs(rawArgs ?? {});
    if (!parsedArgs.ok) continue;

    const requestHash = hashPayload(parsedArgs.args);
    let existing: Pick<IdempotencyRecord, "requestHash" | "status"> | null = null;
    try {
      existing = await lookup(token.ownerId, tool.name, envelope.key);
    } catch {
      // DB hiccup: let the tool wrapper report it as a tool error.
      continue;
    }
    if (!existing) continue;

    if (existing.requestHash !== requestHash) {
      errors.push({
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: {
          code: IDEMPOTENCY_CONFLICT_ERROR_CODE,
          message: `409 Conflict: idempotency_key '${envelope.key}' já foi usada em ${tool.name} com payload diferente`,
        },
      });
    } else if (existing.status === "pending") {
      errors.push({
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: {
          code: IDEMPOTENCY_CONFLICT_ERROR_CODE,
          message: `409 Conflict: idempotency_key '${envelope.key}' está em execução em ${tool.name}`,
        },
      });
    }
  }

  if (errors.length === 0) return null;
  return Array.isArray(parsedBody) ? errors : (errors[0] ?? null);
}

export type { ToolContext };
