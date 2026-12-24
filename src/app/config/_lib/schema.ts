import type { McpScope } from "@/lib/mcp/scopes";

/**
 * Pure parsing/validation for the `/config` forms (kept framework-free so the
 * page, the Server Actions and the tests share one definition).
 */

export const CONFIG_PATH = "/config";
export const ACCOUNT_NAME_MAX = 60;
export const TOKEN_NAME_MAX = 60;
export const AI_MODEL_MAX = 120;
export const AI_BASE_URL_MAX = 300;
export const AI_API_KEY_MIN = 8;
export const AI_API_KEY_MAX = 300;

export type AiProviderChoice = "opencode-go" | "openai-compatible";

/** Providers the settings UI can pick (env can also set them). */
export const AI_PROVIDER_OPTIONS: readonly { value: AiProviderChoice; label: string }[] =
  [
    { value: "opencode-go", label: "OpenCode Go (padrão · deepseek-v4.1-flash)" },
    { value: "openai-compatible", label: "OpenAI-compatível (endpoint próprio)" },
  ];

/** Scopes the UI can create. `admin` is reserved for rotation/audit via CLI. */
export const TOKEN_SCOPE_OPTIONS: readonly { value: McpScope; label: string }[] = [
  { value: "read", label: "read — leitura (tools read)" },
  { value: "write", label: "write — leitura + escrita" },
];

export const SCOPE_LABELS: Record<McpScope, string> = {
  read: "read",
  write: "write",
  admin: "admin",
};

export const ACCOUNT_KIND_LABELS: Record<string, string> = {
  cash: "Caixa",
  bank: "Banco",
  liquidity: "Liquidez",
  card: "Cartão",
};

export interface AccountUpdateData {
  id: string;
  name: string;
  usable: boolean;
  outsideBalance: boolean;
}

export type ParseResult<T> =
  | { success: true; data: T }
  | { success: false; message: string; fieldErrors?: Record<string, string> };

function readString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

function readCheckbox(formData: FormData, key: string): boolean {
  const value = formData.get(key);
  return value === "on" || value === "true" || value === "1";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseAccountUpdateForm(
  formData: FormData,
): ParseResult<AccountUpdateData> {
  const id = readString(formData, "id").trim();
  if (!UUID_RE.test(id)) {
    return { success: false, message: "Conta inválida." };
  }

  const name = readString(formData, "name").trim().replace(/\s+/g, " ");
  if (name.length === 0 || name.length > ACCOUNT_NAME_MAX) {
    return {
      success: false,
      message: `Informe um nome de 1 a ${ACCOUNT_NAME_MAX} caracteres.`,
      fieldErrors: { name: `Use de 1 a ${ACCOUNT_NAME_MAX} caracteres.` },
    };
  }

  return {
    success: true,
    data: {
      id,
      name,
      usable: readCheckbox(formData, "usable"),
      outsideBalance: readCheckbox(formData, "outside_balance"),
    },
  };
}

export interface CategoryToggleData {
  id: string;
  isActive: boolean;
}

export function parseCategoryToggleForm(
  formData: FormData,
): ParseResult<CategoryToggleData> {
  const id = readString(formData, "id").trim();
  if (!UUID_RE.test(id)) {
    return { success: false, message: "Categoria inválida." };
  }
  const raw = readString(formData, "isActive").trim();
  if (raw !== "true" && raw !== "false") {
    return { success: false, message: "Categoria inválida." };
  }
  return { success: true, data: { id, isActive: raw === "true" } };
}

export interface TokenCreateData {
  name: string;
  scope: "read" | "write";
}

export function parseTokenCreateForm(formData: FormData): ParseResult<TokenCreateData> {
  const name = readString(formData, "name").trim().replace(/\s+/g, " ");
  const rawScope = readString(formData, "scope").trim();
  const fieldErrors: Record<string, string> = {};

  if (name.length === 0 || name.length > TOKEN_NAME_MAX) {
    fieldErrors.name = `Use de 1 a ${TOKEN_NAME_MAX} caracteres.`;
  }
  if (rawScope !== "read" && rawScope !== "write") {
    fieldErrors.scope = "Escolha um escopo válido.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { success: false, message: "Revise os campos do token.", fieldErrors };
  }

  return { success: true, data: { name, scope: rawScope as "read" | "write" } };
}

export interface AiSettingsUpdateData {
  provider: AiProviderChoice;
  model: string | null;
  baseUrl: string | null;
  /** null means "keep the stored key" (blank field on save). */
  apiKey: string | null;
}

export function parseAiSettingsForm(
  formData: FormData,
): ParseResult<AiSettingsUpdateData> {
  const fieldErrors: Record<string, string> = {};
  const providerRaw = readString(formData, "provider").trim();
  if (providerRaw !== "opencode-go" && providerRaw !== "openai-compatible") {
    fieldErrors.provider = "Escolha um provedor válido.";
  }

  const modelRaw = readString(formData, "model").trim();
  if (modelRaw.length > AI_MODEL_MAX) {
    fieldErrors.model = `Use até ${AI_MODEL_MAX} caracteres (ou deixe em branco).`;
  }

  const baseUrlRaw = readString(formData, "base_url").trim();
  let baseUrl: string | null = null;
  if (baseUrlRaw.length > 0) {
    if (baseUrlRaw.length > AI_BASE_URL_MAX) {
      fieldErrors.base_url = `Use até ${AI_BASE_URL_MAX} caracteres.`;
    } else {
      try {
        const url = new URL(baseUrlRaw);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          throw new Error("unsupported protocol");
        }
        baseUrl = baseUrlRaw.replace(/\/+$/, "");
      } catch {
        fieldErrors.base_url = "Informe uma URL http(s) válida ou deixe em branco.";
      }
    }
  }

  const apiKeyRaw = readString(formData, "api_key").trim();
  if (apiKeyRaw.length > 0) {
    if (apiKeyRaw.length < AI_API_KEY_MIN || apiKeyRaw.length > AI_API_KEY_MAX) {
      fieldErrors.api_key = `Use de ${AI_API_KEY_MIN} a ${AI_API_KEY_MAX} caracteres.`;
    } else if (/\s/.test(apiKeyRaw)) {
      fieldErrors.api_key = "A API key não pode conter espaços.";
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { success: false, message: "Revise os campos de IA.", fieldErrors };
  }

  return {
    success: true,
    data: {
      provider: providerRaw as AiProviderChoice,
      model: modelRaw.length > 0 ? modelRaw : null,
      baseUrl,
      apiKey: apiKeyRaw.length > 0 ? apiKeyRaw : null,
    },
  };
}

export interface TokenCreatedView {
  token: string;
  name: string;
  scope: McpScope;
}

export interface TokenActionState {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
  created?: TokenCreatedView;
}

export const INITIAL_TOKEN_ACTION_STATE: TokenActionState = { ok: false };

/** Flash messages for the redirect-based actions (`?ok=` / `?erro=`). */
export const FLASH_OK: Record<string, string> = {
  "perfil-atualizado": "Perfil atualizado. O assistente já usa os novos dados.",
  "conta-atualizada": "Conta atualizada.",
  "categoria-atualizada": "Categoria atualizada.",
  "token-revogado": "Token revogado. A próxima chamada com ele recebe 401.",
  "ai-atualizada":
    "Configuração de IA salva. O assistente já usa o provedor novo nesta conta.",
  "ai-removida":
    "Chave de IA removida desta conta. O assistente volta ao provedor do servidor (ou às regras).",
};

export const FLASH_ERROR: Record<string, string> = {
  "perfil-invalido":
    "Revise os dados do perfil (nome e pelo menos um objetivo são obrigatórios).",
  "perfil-erro": "Não foi possível salvar o perfil. Tente novamente.",
  "conta-invalida": "Confira o nome da conta (1 a 60 caracteres).",
  "conta-duplicada": "Já existe uma conta com esse nome.",
  "conta-nao-encontrada": "Conta não encontrada.",
  "conta-erro": "Não foi possível salvar a conta. Tente novamente.",
  "categoria-invalida": "Categoria inválida.",
  "categoria-nao-encontrada": "Categoria não encontrada.",
  "categoria-erro": "Não foi possível atualizar a categoria. Tente novamente.",
  "token-invalido": "Identificador de token inválido.",
  "token-limite":
    "Muitas tentativas de gerenciar tokens. Aguarde alguns minutos e tente de novo.",
  "token-nao-encontrado": "Token não encontrado.",
  "token-erro": "Não foi possível revogar o token. Tente novamente.",
  "ai-invalida": "Revise os campos de IA (provedor, modelo, URL e API key).",
  "ai-chave-obrigatoria":
    "Informe uma API key de IA para conectar sua chave (8 a 300 caracteres).",
  "ai-erro": "Não foi possível salvar a configuração de IA. Tente novamente.",
};

export interface ConfigFlash {
  tone: "ok" | "error";
  message: string;
}

export function resolveConfigFlash(
  ok: string | undefined,
  erro: string | undefined,
): ConfigFlash | null {
  if (ok && Object.hasOwn(FLASH_OK, ok)) {
    return { tone: "ok", message: FLASH_OK[ok] as string };
  }
  if (erro && Object.hasOwn(FLASH_ERROR, erro)) {
    return { tone: "error", message: FLASH_ERROR[erro] as string };
  }
  return null;
}
