import "server-only";

/**
 * Optional OpenAI-compatible chat provider for the assistant.
 *
 * Configured by env: `AI_API_KEY` (+ optional `AI_PROVIDER_BASE_URL`, default
 * https://api.openai.com/v1, and `AI_MODEL`, default gpt-4o-mini). Without a
 * key `resolveAiConfig` returns null and the assistant falls back to the
 * deterministic rules engine. Failures or timeouts also return null — the
 * fallback is always available.
 */

export const DEFAULT_AI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_AI_MODEL = "gpt-4o-mini";
const AI_TIMEOUT_MS = 20_000;

export interface AiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export function resolveAiConfig(source: {
  AI_API_KEY?: string | undefined;
  AI_PROVIDER_BASE_URL?: string | undefined;
  AI_MODEL?: string | undefined;
}): AiConfig | null {
  const apiKey = source.AI_API_KEY?.trim();
  if (!apiKey) return null;
  return {
    apiKey,
    baseUrl: (source.AI_PROVIDER_BASE_URL?.trim() || DEFAULT_AI_BASE_URL).replace(
      /\/+$/,
      "",
    ),
    model: source.AI_MODEL?.trim() || DEFAULT_AI_MODEL,
  };
}

/** Calls `POST {baseUrl}/chat/completions`; returns the text or null on failure. */
export async function completeWithAi(
  config: AiConfig,
  messages: readonly ChatMessage[],
): Promise<string | null> {
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0.2,
        max_tokens: 600,
      }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.error(`[assistant] AI provider returned HTTP ${response.status}`);
      return null;
    }

    const payload = (await response.json()) as {
      choices?: { message?: { content?: string | null } }[];
    };
    const content = payload.choices?.[0]?.message?.content?.trim();
    return content && content.length > 0 ? content : null;
  } catch (error) {
    console.error(
      "[assistant] AI provider call failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return null;
  }
}
