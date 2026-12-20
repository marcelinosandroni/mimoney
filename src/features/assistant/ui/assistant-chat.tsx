"use client";

import { useState } from "react";

interface AssistantReply {
  answer: string;
  source: "ai" | "fallback";
}

const SUGGESTIONS = [
  "Qual é o meu saldo disponível?",
  "Onde estou gastando mais?",
  "Quais contas vencem esta semana?",
  "Qual plano para os meus objetivos?",
];

/**
 * Per-user assistant chat — POSTs to `/api/assistant` (session cookie auth).
 * Works with the AI provider or the deterministic rules fallback; the badge
 * tells which one answered.
 */
export function AssistantChat() {
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<
    { id: string; question: string; reply: AssistantReply }[]
  >([]);

  async function submit() {
    const trimmed = question.trim();
    if (trimmed.length === 0 || pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: trimmed }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        setError(
          payload?.error === "unauthorized"
            ? "Sua sessão expirou. Entre novamente."
            : "O assistente não conseguiu responder agora. Tente de novo.",
        );
        return;
      }
      const reply = (await response.json()) as AssistantReply;
      const item = { id: crypto.randomUUID(), question: trimmed, reply };
      setHistory((current) => [item, ...current].slice(0, 6));
      setQuestion("");
    } catch {
      setError("Falha de conexão com o assistente.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="card flex flex-col gap-4" aria-labelledby="assistant-chat-title">
      <div>
        <p className="kicker">pergunte ao assistente</p>
        <h2
          id="assistant-chat-title"
          className="mt-2 text-headline-md font-extrabold tracking-tight"
        >
          Sua vida financeira em uma resposta
        </h2>
      </div>

      <div className="flex flex-wrap gap-2">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            className="chip tap-target cursor-pointer px-3 text-body-sm"
            onClick={() => setQuestion(suggestion)}
          >
            {suggestion}
          </button>
        ))}
      </div>

      <form
        className="flex flex-col gap-3 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label htmlFor="assistant-question" className="sr-only">
          Pergunta ao assistente
        </label>
        <input
          id="assistant-question"
          name="question"
          type="text"
          maxLength={500}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Ex.: quanto sobrou este mês?"
          className="field flex-1"
          autoComplete="off"
        />
        <button type="submit" className="btn-primary tap-target px-5" disabled={pending}>
          {pending ? "Pensando…" : "Perguntar"}
        </button>
      </form>

      {error ? (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      ) : null}

      {history.length > 0 ? (
        <ul className="flex flex-col gap-3" aria-live="polite">
          {history.map((entry) => (
            <li
              key={entry.id}
              className="rounded-lg border border-border-subtle bg-surface-raised px-4 py-3"
            >
              <p className="text-body-sm font-semibold text-text-primary">
                {entry.question}
              </p>
              <p className="mt-2 text-body-sm text-text-secondary">
                {entry.reply.answer}
              </p>
              <p className="mt-2 label-mono">
                {entry.reply.source === "ai" ? "resposta · IA" : "resposta · regras"}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
