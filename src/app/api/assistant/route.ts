import { connection } from "next/server";
import { z } from "zod";
import {
  askAssistant,
  loadAssistantOverview,
} from "@/features/assistant/application/assistant";
import { getOwner } from "@/lib/auth/owner";

/**
 * `/api/assistant` — the per-user financial assistant.
 *
 * GET  → { facts, insights, insightsSource, aiConfigured, aiProvider, aiModel, aiSource }.
 * POST → { question } → { answer, source: "ai" | "fallback" }.
 *
 * Auth is the Supabase session cookie (`getOwner`); 401 without it. Reads use
 * the session client only (RLS), never service_role.
 */

export const maxDuration = 60;

const QuestionSchema = z.object({
  question: z.string().trim().min(1).max(500),
});

export async function GET(): Promise<Response> {
  await connection();
  const owner = await getOwner();
  if (!owner) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const overview = await loadAssistantOverview();
    return Response.json(
      {
        profile: overview.facts.profile,
        facts: overview.facts,
        insights: overview.insights,
        insightsSource: overview.insightsSource,
        aiConfigured: overview.aiConfigured,
        aiProvider: overview.aiProvider,
        aiModel: overview.aiModel,
        aiSource: overview.aiSource,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error(
      "[assistant] GET failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const owner = await getOwner();
  if (!owner) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid-json" }, { status: 400 });
  }

  const parsed = QuestionSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "invalid-question" }, { status: 400 });
  }

  try {
    const result = await askAssistant(parsed.data.question);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(
      "[assistant] POST failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
}
