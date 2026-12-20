import type { ConfigAiStatus } from "../_lib/queries";
import { AI_PROVIDER_OPTIONS } from "../_lib/schema";
import { removeAiSettingsAction, saveAiSettingsAction } from "../actions";

function providerLabel(provider: string): string {
  return provider === "opencode-go" ? "OpenCode Go" : "OpenAI-compatível";
}

/**
 * `/config#ia` — optional per-user AI provider (OpenCode Go or any
 * OpenAI-compatible endpoint). The stored API key is never sent to the browser;
 * the panel only renders whether a user key exists and which provider is active.
 */
export function AiPanel({ ai, error }: { ai: ConfigAiStatus; error: boolean }) {
  const active = ai.active;
  const defaultProvider = ai.user?.provider ?? active?.provider ?? "opencode-go";

  return (
    <section
      id="ia"
      className="card scroll-mt-24"
      aria-labelledby="ai-panel-title"
      data-testid="ai-panel"
    >
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="kicker">assistente IA</p>
          <h2
            id="ai-panel-title"
            className="mt-2 text-headline-md font-extrabold tracking-tight"
          >
            Provedor de IA
          </h2>
        </div>
        <p className="label-mono" data-testid="ai-active-provider">
          {active ? `${providerLabel(active.provider)} · ${active.model}` : "modo regras"}
        </p>
      </div>
      <p className="mt-3 max-w-2xl text-body-sm text-text-secondary">
        Conecte sua chave do OpenCode Go (ou outro provedor OpenAI-compatível) para o
        assistente analisar seus dados ao vivo e gerar insights reais. Sem chave pessoal,
        ele usa a chave do servidor se existir; sem nenhuma, responde pelas regras.
      </p>

      <p
        role="status"
        data-testid="ai-status"
        className={
          active
            ? "mt-4 rounded-lg border border-primary/40 bg-primary/10 px-4 py-3 text-body-sm text-primary"
            : "mt-4 rounded-lg border border-border-subtle bg-surface-raised px-4 py-3 text-body-sm text-text-secondary"
        }
      >
        {active
          ? `Ativo: ${providerLabel(active.provider)} · ${active.model} — ${
              active.source === "user" ? "usando sua chave" : "usando a chave do servidor"
            }.`
          : "Modo regras — nenhuma chave de IA configurada. Insights e respostas usam apenas as regras determinísticas."}
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          Não foi possível ler sua configuração de IA agora. Você ainda pode salvar uma
          chave nova abaixo.
        </p>
      ) : null}

      {!ai.user && ai.env ? (
        <p className="mt-3 max-w-2xl text-body-sm text-text-secondary">
          O servidor tem uma chave configurada. Se você salvar sua própria chave, ela
          passa a valer só para a sua conta.
        </p>
      ) : null}

      <form action={saveAiSettingsAction} className="mt-6 flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ai-provider" className="field-label">
              Provedor
            </label>
            <select
              id="ai-provider"
              name="provider"
              defaultValue={defaultProvider}
              className="field"
            >
              {AI_PROVIDER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-model" className="field-label">
              Modelo (opcional)
            </label>
            <input
              id="ai-model"
              name="model"
              type="text"
              maxLength={120}
              autoComplete="off"
              defaultValue={ai.user?.model ?? ""}
              placeholder="deepseek-v4.1-flash"
              className="field"
            />
          </div>
        </div>
        <div>
          <label htmlFor="ai-base-url" className="field-label">
            URL base (opcional)
          </label>
          <input
            id="ai-base-url"
            name="base_url"
            type="url"
            maxLength={300}
            autoComplete="off"
            defaultValue={ai.user?.baseUrl ?? ""}
            placeholder="https://opencode.ai/zen/go/v1"
            className="field"
          />
        </div>
        <div>
          <label htmlFor="ai-api-key" className="field-label">
            API key
            {ai.user ? " (deixe em branco para manter a atual)" : ""}
          </label>
          <input
            id="ai-api-key"
            name="api_key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={
              ai.user ? "•••••••• (chave salva)" : "Cole sua API key do OpenCode Go"
            }
            className="field"
            aria-describedby="ai-api-key-help"
          />
          <p id="ai-api-key-help" className="mt-1 text-body-sm text-text-secondary">
            A chave fica salva só na sua conta (RLS) e é usada apenas no servidor; nunca
            aparece na tela nem no navegador.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="submit" className="btn-primary tap-target px-5">
            Salvar IA
          </button>
        </div>
      </form>

      {ai.user ? (
        <form action={removeAiSettingsAction} className="mt-4">
          <button
            type="submit"
            className="btn-secondary tap-target px-3 text-body-sm"
            data-testid="ai-remove-button"
          >
            Remover minha chave
          </button>
        </form>
      ) : null}
    </section>
  );
}
