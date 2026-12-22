import "server-only";

import { createHash, randomUUID } from "node:crypto";

/**
 * Optional AI chat provider for the assistant.
 *
 * Two OpenAI-compatible providers are supported:
 * - `opencode-go` — OpenCode Go gateway (`https://opencode.ai/zen/go/v1`,
 *   default model `deepseek-v4.1-flash`). Configured by `OPENCODE_GO_API_KEY`
 *   (also picked up when only `AI_PROVIDER=opencode-go` + `AI_API_KEY` are
 *   set). Every request carries `x-opencode-session` — without it the gateway
 *   answers 400 MissingSessionID.
 * - `openai-compatible` — any OpenAI-compatible endpoint (`AI_API_KEY`,
 *   optional `AI_PROVIDER_BASE_URL`, `AI_MODEL`).
 *
 * Without a key `resolveAiConfig` returns null and the assistant falls back to
 * the deterministic rules engine. Failures or timeouts also return null — the
 * fallback is always available.
 */

export type AiProviderId = "opencode-go" | "openai-compatible";
export type AiReasoningEffort = "low" | "high" | "max";

export const OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
export const OPENCODE_GO_DEFAULT_MODEL = "deepseek-v4.1-flash";
export const DEFAULT_AI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_AI_MODEL = "gpt-4o-mini";
const AI_TIMEOUT_MS = 25_000;
const SESSION_PREFIX = "mimoney-";

export interface AiConfig {
  provider: AiProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  /** Only sent when the provider supports it (OpenCode Go reasoning models). */
  reasoningEffort?: AiReasoningEffort;
}

export interface AiEnvSource {
  AI_PROVIDER?: string | undefined;
  AI_API_KEY?: string | undefined;
  AI_PROVIDER_BASE_URL?: string | undefined;
  AI_MODEL?: string | undefined;
  OPENCODE_GO_API_KEY?: string | undefined;
  OPENCODE_GO_BASE_URL?: string | undefined;
  OPENCODE_GO_REASONING_EFFORT?: string | undefined;
}

export interface UserAiSettingsInput {
  provider?: string | null;
  model?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface EffectiveAiConfig {
  config: AiConfig | null;
  source: "user" | "env" | "none";
}

function trimToUndefined(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export function normalizeAiProvider(value: string | null | undefined): AiProviderId {
  const normalized = value?.trim().toLowerCase();
  return normalized === "opencode-go" || normalized === "opencode_go"
    ? "opencode-go"
    : "openai-compatible";
}

export function defaultsForProvider(provider: AiProviderId): {
  baseUrl: string;
  model: string;
} {
  return provider === "opencode-go"
    ? { baseUrl: OPENCODE_GO_BASE_URL, model: OPENCODE_GO_DEFAULT_MODEL }
    : { baseUrl: DEFAULT_AI_BASE_URL, model: DEFAULT_AI_MODEL };
}

export function modelForProvider(
  provider: AiProviderId,
  model: string | null | undefined,
): string {
  return trimToUndefined(model) ?? defaultsForProvider(provider).model;
}

function reasoningEffortFromEnv(source: AiEnvSource): AiReasoningEffort | undefined {
  const raw = trimToUndefined(source.OPENCODE_GO_REASONING_EFFORT)?.toLowerCase();
  if (raw === "none" || raw === "off") return undefined;
  if (raw === "high" || raw === "max") return raw;
  return "low";
}

function buildOpenCodeGoConfig(input: {
  apiKey: string;
  baseUrl: string;
  model: string;
  reasoningEffort: AiReasoningEffort | undefined;
}): AiConfig {
  return {
    provider: "opencode-go",
    apiKey: input.apiKey,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    model: input.model,
    ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
  };
}

/** Resolves the deployment-level provider from env (no user settings). */
export function resolveAiConfig(source: AiEnvSource): AiConfig | null {
  const explicitProvider = trimToUndefined(source.AI_PROVIDER)?.toLowerCase();
  const opencodeKey = trimToUndefined(source.OPENCODE_GO_API_KEY);
  const genericKey = trimToUndefined(source.AI_API_KEY);

  const provider: AiProviderId =
    explicitProvider === "opencode-go" || explicitProvider === "opencode_go"
      ? "opencode-go"
      : explicitProvider
        ? "openai-compatible"
        : opencodeKey
          ? "opencode-go"
          : "openai-compatible";

  if (provider === "opencode-go") {
    const apiKey = opencodeKey ?? genericKey;
    if (!apiKey) return null;
    return buildOpenCodeGoConfig({
      apiKey,
      baseUrl:
        trimToUndefined(source.OPENCODE_GO_BASE_URL) ??
        trimToUndefined(source.AI_PROVIDER_BASE_URL) ??
        OPENCODE_GO_BASE_URL,
      model: trimToUndefined(source.AI_MODEL) ?? OPENCODE_GO_DEFAULT_MODEL,
      reasoningEffort: reasoningEffortFromEnv(source),
    });
  }

  if (!genericKey) return null;
  return {
    provider: "openai-compatible",
    apiKey: genericKey,
    baseUrl: normalizeBaseUrl(
      trimToUndefined(source.AI_PROVIDER_BASE_URL) ?? DEFAULT_AI_BASE_URL,
    ),
    model: trimToUndefined(source.AI_MODEL) ?? DEFAULT_AI_MODEL,
  };
}

/**
 * Per-user settings win when they carry an API key; otherwise the deployment
 * env provider is used; otherwise the assistant stays on the rules engine.
 */
export function resolveEffectiveAiConfig(
  settings: UserAiSettingsInput | null,
  envSource: AiEnvSource,
): EffectiveAiConfig {
  const apiKey = trimToUndefined(settings?.apiKey);
  if (settings && apiKey) {
    const provider = normalizeAiProvider(settings.provider);
    if (provider === "opencode-go") {
      return {
        config: buildOpenCodeGoConfig({
          apiKey,
          baseUrl:
            trimToUndefined(settings.baseUrl) ??
            trimToUndefined(envSource.OPENCODE_GO_BASE_URL) ??
            OPENCODE_GO_BASE_URL,
          model: trimToUndefined(settings.model) ?? OPENCODE_GO_DEFAULT_MODEL,
          reasoningEffort: reasoningEffortFromEnv(envSource),
        }),
        source: "user",
      };
    }
    return {
      config: {
        provider,
        apiKey,
        baseUrl: normalizeBaseUrl(
          trimToUndefined(settings.baseUrl) ??
            trimToUndefined(envSource.AI_PROVIDER_BASE_URL) ??
            DEFAULT_AI_BASE_URL,
        ),
        model: trimToUndefined(settings.model) ?? DEFAULT_AI_MODEL,
      },
      source: "user",
    };
  }

  const envConfig = resolveAiConfig(envSource);
  return { config: envConfig, source: envConfig ? "env" : "none" };
}

/** Opaque, stable, per-user session id for OpenCode Go request affinity. */
export function sessionIdForUser(userId: string): string {
  const digest = createHash("sha256").update(userId).digest("hex").slice(0, 24);
  return `${SESSION_PREFIX}${digest}`;
}

export interface CompleteAiOptions {
  sessionId?: string;
  maxTokens?: number;
  /** Ask for a JSON object response (`response_format: json_object`). */
  json?: boolean;
}

/** OpenAI-compatible function/tool calling types. */
export interface AiToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export type AiChatMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: AiToolCall[];
    }
  | { role: "tool"; content: string; tool_call_id: string; name?: string };

export interface ChatWithAiOptions extends CompleteAiOptions {
  tools?: readonly AiToolSpec[];
  toolChoice?: "auto" | "none";
}

export interface AiChatResult {
  content: string | null;
  toolCalls: AiToolCall[];
}

function cleanContent(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const withoutReasoning = raw.replace(/[\s\S]*?<\/think>/gi, "").trim();
  return withoutReasoning.length > 0 ? withoutReasoning : null;
}

function sanitizeToolCalls(raw: unknown): AiToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: AiToolCall[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const call = item as {
      id?: unknown;
      type?: unknown;
      function?: { name?: unknown; arguments?: unknown };
    };
    const name = call.function?.name;
    if (typeof name !== "string" || name.trim().length === 0) continue;
    const rawArgs = call.function?.arguments;
    const args =
      typeof rawArgs === "string"
        ? rawArgs
        : rawArgs === undefined || rawArgs === null
          ? "{}"
          : JSON.stringify(rawArgs);
    calls.push({
      id:
        typeof call.id === "string" && call.id.length > 0
          ? call.id
          : `call_${calls.length + 1}`,
      type: "function",
      function: { name: name.trim(), arguments: args },
    });
  }
  return calls;
}

/**
 * Calls `POST {baseUrl}/chat/completions` and returns the assistant message
 * (text + any tool calls). Returns null on transport/HTTP failure so callers
 * can fall back or report a failed step.
 */
export async function chatWithAi(
  config: AiConfig,
  messages: readonly AiChatMessage[],
  options: ChatWithAiOptions = {},
): Promise<AiChatResult | null> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${config.apiKey}`,
    "user-agent": "mimoney-assistant/1.0",
  };
  if (config.provider === "opencode-go") {
    headers["x-opencode-session"] = options.sessionId ?? sessionIdForUser(randomUUID());
  }

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: 0.2,
    max_tokens: options.maxTokens ?? 800,
  };
  if (config.reasoningEffort) body.reasoning_effort = config.reasoningEffort;
  if (options.json) body.response_format = { type: "json_object" };
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools;
    body.tool_choice = options.toolChoice ?? "auto";
  }

  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.error(`[assistant] AI provider returned HTTP ${response.status}`);
      return null;
    }

    const payload = (await response.json()) as {
      choices?: {
        message?: {
          content?: string | null;
          tool_calls?: unknown;
        };
      }[];
    };
    const message = payload.choices?.[0]?.message;
    return {
      content: cleanContent(message?.content),
      toolCalls: sanitizeToolCalls(message?.tool_calls),
    };
  } catch (error) {
    console.error(
      "[assistant] AI provider call failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return null;
  }
}

/** Calls `POST {baseUrl}/chat/completions`; returns the text or null on failure. */
export async function completeWithAi(
  config: AiConfig,
  messages: readonly ChatMessage[] | readonly AiChatMessage[],
  options: CompleteAiOptions = {},
): Promise<string | null> {
  const result = await chatWithAi(config, messages, options);
  return result?.content ?? null;
}
