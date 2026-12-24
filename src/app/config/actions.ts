"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createSupabaseTokenStore,
  createToken,
  revokeToken,
} from "@/lib/mcp/token-service";
import { checkRateLimit, TOKEN_MUTATION_LIMIT } from "@/lib/server/rate-limit";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { requireConfigOwner } from "./_lib/owner";
import {
  CONFIG_PATH,
  parseAccountUpdateForm,
  parseAiSettingsForm,
  parseCategoryToggleForm,
  parseTokenCreateForm,
  type TokenActionState,
} from "./_lib/schema";

function go(params: string): never {
  redirect(`${CONFIG_PATH}?${params}`);
}

function revalidateConfig(): void {
  revalidatePath(CONFIG_PATH);
  revalidatePath("/");
}

function describeAccountError(error: { code?: string | null }): string {
  switch (error.code) {
    case "23505":
      return "conta-duplicada";
    case "23514":
      return "conta-invalida";
    case "42501":
      return "conta-erro";
    default:
      return "conta-erro";
  }
}

/**
 * Updates an account's display name and the two balance flags
 * (`usable`, `outside_balance`) without touching any other column. Order:
 * auth → parse → authenticated Supabase client under RLS → revalidate/redirect.
 */
export async function updateAccountFormAction(formData: FormData): Promise<void> {
  const owner = await requireConfigOwner();

  const parsed = parseAccountUpdateForm(formData);
  if (!parsed.success) go("erro=conta-invalida#contas");

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("accounts")
    .update({
      name: parsed.data.name,
      usable: parsed.data.usable,
      outside_balance: parsed.data.outsideBalance,
    })
    .eq("id", parsed.data.id)
    .eq("owner_id", owner.id)
    .select("id");

  if (error) {
    console.error("[config] account update failed:", error.code, error.message);
    go(`erro=${describeAccountError(error)}#contas`);
  }
  if (!data || data.length === 0) go("erro=conta-nao-encontrada#contas");

  revalidateConfig();
  go("ok=conta-atualizada#contas");
}

/** Activates/deactivates a category (never deletes — history keeps the link). */
export async function toggleCategoryFormAction(formData: FormData): Promise<void> {
  const owner = await requireConfigOwner();

  const parsed = parseCategoryToggleForm(formData);
  if (!parsed.success) go("erro=categoria-invalida#categorias");

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("categories")
    .update({ is_active: parsed.data.isActive })
    .eq("id", parsed.data.id)
    .eq("owner_id", owner.id)
    .select("id");

  if (error) {
    console.error("[config] category toggle failed:", error.code, error.message);
    go("erro=categoria-erro#categorias");
  }
  if (!data || data.length === 0) go("erro=categoria-nao-encontrada#categorias");

  revalidateConfig();
  revalidatePath("/lancamentos");
  go("ok=categoria-atualizada#categorias");
}

/**
 * Creates an MCP token. The clear token is returned ONCE in the action state
 * (rendered by the client form); only the sha256 hash is persisted.
 */
export async function createTokenAction(
  _previous: TokenActionState,
  formData: FormData,
): Promise<TokenActionState> {
  const owner = await requireConfigOwner();

  const limit = checkRateLimit(`mcp-token:${owner.id}`, TOKEN_MUTATION_LIMIT);
  if (!limit.allowed) {
    return {
      ok: false,
      message:
        "Muitas tentativas de criar tokens. Aguarde alguns minutos e tente de novo.",
    };
  }

  const parsed = parseTokenCreateForm(formData);
  if (!parsed.success) {
    return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  }

  const supabase = await createSupabaseServerClient();
  const store = createSupabaseTokenStore(supabase, owner.id);
  const result = await createToken(store, parsed.data, owner.id);

  if (!result.ok) {
    switch (result.error) {
      case "invalid_name":
        return {
          ok: false,
          message: "Informe um nome de token válido.",
          fieldErrors: { name: "Use de 1 a 60 caracteres." },
        };
      case "invalid_scope":
        return {
          ok: false,
          message: "Escolha um escopo válido.",
          fieldErrors: { scope: "Escolha um escopo válido." },
        };
      case "name_taken":
        return {
          ok: false,
          message: "Já existe um token ativo com esse nome.",
          fieldErrors: { name: "Já existe um token ativo com esse nome." },
        };
      default:
        console.error("[config] token create failed");
        return { ok: false, message: "Não foi possível criar o token. Tente novamente." };
    }
  }

  revalidatePath(CONFIG_PATH);
  return {
    ok: true,
    created: {
      token: result.token,
      name: result.row.name,
      scope: result.row.scope,
    },
  };
}

/** Revokes a token (sets `revoked_at`). Next /api/mcp call with it → 401. */
export async function revokeTokenFormAction(formData: FormData): Promise<void> {
  const owner = await requireConfigOwner();

  const limit = checkRateLimit(`mcp-token:${owner.id}`, TOKEN_MUTATION_LIMIT);
  if (!limit.allowed) go("erro=token-limite#tokens");

  const id = formData.get("id");
  if (typeof id !== "string" || id.trim().length === 0) {
    go("erro=token-invalido#tokens");
  }

  const supabase = await createSupabaseServerClient();
  const store = createSupabaseTokenStore(supabase, owner.id);
  const result = await revokeToken(store, id);

  if (!result.ok) {
    const code =
      result.error === "not_found"
        ? "token-nao-encontrado"
        : result.error === "invalid_id"
          ? "token-invalido"
          : "token-erro";
    if (result.error === "db_error") {
      console.error("[config] token revoke failed");
    }
    go(`erro=${code}#tokens`);
  }

  revalidatePath(CONFIG_PATH);
  go("ok=token-revogado#tokens");
}

/**
 * Saves the signed-in user's own AI provider settings. A blank API key keeps
 * the stored key; without any stored key the action fails with a clear flash.
 */
export async function saveAiSettingsAction(formData: FormData): Promise<void> {
  const owner = await requireConfigOwner();

  const parsed = parseAiSettingsForm(formData);
  if (!parsed.success) go("erro=ai-invalida#ia");

  const supabase = await createSupabaseServerClient();
  const existing = await supabase
    .from("user_ai_settings")
    .select("api_key")
    .eq("user_id", owner.id)
    .maybeSingle<{ api_key: string }>();

  if (existing.error) {
    console.error(
      "[config] ai settings read failed:",
      existing.error.code,
      existing.error.message,
    );
    go("erro=ai-erro#ia");
  }

  const apiKey = parsed.data.apiKey ?? existing.data?.api_key ?? null;
  if (!apiKey) go("erro=ai-chave-obrigatoria#ia");

  const { error } = await supabase.from("user_ai_settings").upsert(
    {
      user_id: owner.id,
      provider: parsed.data.provider,
      model: parsed.data.model,
      base_url: parsed.data.baseUrl,
      api_key: apiKey,
    },
    { onConflict: "user_id" },
  );

  if (error) {
    console.error("[config] ai settings save failed:", error.code, error.message);
    go("erro=ai-erro#ia");
  }

  revalidateConfig();
  revalidatePath("/assistente");
  go("ok=ai-atualizada#ia");
}

/** Removes the signed-in user's own AI settings (back to env provider/rules). */
export async function removeAiSettingsAction(): Promise<void> {
  const owner = await requireConfigOwner();
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase
    .from("user_ai_settings")
    .delete()
    .eq("user_id", owner.id);

  if (error) {
    console.error("[config] ai settings delete failed:", error.code, error.message);
    go("erro=ai-erro#ia");
  }

  revalidateConfig();
  revalidatePath("/assistente");
  go("ok=ai-removida#ia");
}
