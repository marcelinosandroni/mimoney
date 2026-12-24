import type { AiChatMessage, AiChatResult, AiToolSpec } from "@/lib/ai/provider";

/**
 * Minimal multi-step tool-calling loop for the assistant (pure orchestration).
 *
 * The provider call and tool execution are injected so unit tests can drive a
 * scripted model without network or database. Tool calls returned in a single
 * assistant message run sequentially in order; each result is appended as a
 * `tool` message and the model is called again until it answers without tool
 * calls or the step budget is exhausted.
 */

export interface AgentToolOutcome {
  ok: boolean;
  summary: string;
  data?: Record<string, unknown>;
  error?: string;
}

export interface AssistantAction {
  tool: string;
  ok: boolean;
  summary: string;
}

export interface RunAssistantAgentOptions {
  messages: AiChatMessage[];
  tools: readonly AiToolSpec[];
  /** Maximum model calls (each assistant turn with tool calls = 1 step). */
  maxSteps?: number;
  callModel: (messages: AiChatMessage[]) => Promise<AiChatResult | null>;
  parseArguments: (
    name: string,
    rawArguments: string,
  ) => { ok: true; args: Record<string, unknown> } | { ok: false; error: string };
  executeTool: (name: string, args: Record<string, unknown>) => Promise<AgentToolOutcome>;
}

export interface RunAssistantAgentResult {
  answer: string | null;
  actions: AssistantAction[];
  failed: boolean;
  steps: number;
}

export const DEFAULT_AGENT_MAX_STEPS = 5;
export const MAX_TOOL_CALLS_PER_STEP = 16;

function toolResultContent(outcome: AgentToolOutcome): string {
  return JSON.stringify(
    outcome.ok
      ? { ok: true, ...(outcome.data ?? {}), resumo: outcome.summary }
      : { ok: false, error: outcome.error ?? outcome.summary },
  );
}

export async function runAssistantAgent(
  options: RunAssistantAgentOptions,
): Promise<RunAssistantAgentResult> {
  const maxSteps = options.maxSteps ?? DEFAULT_AGENT_MAX_STEPS;
  const messages = [...options.messages];
  const actions: AssistantAction[] = [];
  let steps = 0;

  while (steps < maxSteps) {
    steps += 1;
    const result = await options.callModel(messages);
    if (!result) return { answer: null, actions, failed: true, steps };

    if (result.toolCalls.length === 0) {
      const answer = result.content?.trim() ?? "";
      return {
        answer: answer.length > 0 ? answer : null,
        actions,
        failed: answer.length === 0,
        steps,
      };
    }

    messages.push({
      role: "assistant",
      content: result.content ?? "",
      tool_calls: result.toolCalls,
    });

    for (const call of result.toolCalls.slice(0, MAX_TOOL_CALLS_PER_STEP)) {
      const name = call.function.name;
      const parsed = options.parseArguments(name, call.function.arguments);
      let outcome: AgentToolOutcome;
      if (!parsed.ok) {
        outcome = { ok: false, summary: parsed.error, error: parsed.error };
      } else {
        try {
          outcome = await options.executeTool(name, parsed.args);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          outcome = {
            ok: false,
            summary: `${name} falhou: ${message}`,
            error: `${name} falhou: ${message}`,
          };
        }
      }
      actions.push({ tool: name, ok: outcome.ok, summary: outcome.summary });
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        name,
        content: toolResultContent(outcome),
      });
    }
  }

  return { answer: null, actions, failed: true, steps };
}
