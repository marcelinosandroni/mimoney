"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth/owner";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { parseProfileForm, toProfileRow } from "./domain/profile";

const ONBOARDING_PATH = "/onboarding";
const CONFIG_PATH = "/config";

/**
 * Saves the onboarding answers into `user_profiles` for the signed-in user
 * (cookie session + RLS; `user_id` is forced to `auth.uid()`).
 */
export async function saveOnboardingAction(formData: FormData): Promise<void> {
  const owner = await requireOwner();
  const parsed = parseProfileForm(formData);
  if (!parsed.ok) {
    const erro = parsed.messages[0] ?? "Dados inválidos.";
    redirect(`${ONBOARDING_PATH}?erro=${encodeURIComponent(erro)}`);
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase
    .from("user_profiles")
    .upsert(toProfileRow(parsed.data, owner.id), { onConflict: "user_id" });

  if (error) {
    console.error("[onboarding] profile save failed:", error.code, error.message);
    redirect(
      `${ONBOARDING_PATH}?erro=${encodeURIComponent("Não foi possível salvar o perfil agora.")}`,
    );
  }

  revalidatePath("/");
  revalidatePath("/assistente");
  revalidatePath(CONFIG_PATH);
  redirect("/");
}

/**
 * "Pular por agora": records a minimal profile row flagged as skipped so the
 * onboarding does not show again, then lands on the dashboard. The user can
 * fill the rest later in /config.
 */
export async function skipOnboardingAction(): Promise<void> {
  const owner = await requireOwner();
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("user_profiles").upsert(
    {
      user_id: owner.id,
      onboarding_skipped_at: new Date().toISOString(),
      onboarding_completed_at: null,
    },
    { onConflict: "user_id" },
  );
  if (error) {
    console.error("[onboarding] skip save failed:", error.code, error.message);
    redirect(
      `${ONBOARDING_PATH}?erro=${encodeURIComponent("Não foi possível continuar agora.")}`,
    );
  }
  revalidatePath("/");
  redirect("/");
}

/** Profile edit from `/config` — keeps the completed/skipped state intact. */
export async function updateProfileAction(formData: FormData): Promise<void> {
  const owner = await requireOwner();
  const parsed = parseProfileForm(formData);
  if (!parsed.ok) {
    redirect(`${CONFIG_PATH}?erro=perfil-invalido#perfil`);
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase
    .from("user_profiles")
    .upsert(toProfileRow(parsed.data, owner.id), { onConflict: "user_id" });

  if (error) {
    console.error("[config] profile update failed:", error.code, error.message);
    redirect(`${CONFIG_PATH}?erro=perfil-erro#perfil`);
  }

  revalidatePath("/");
  revalidatePath("/assistente");
  revalidatePath(CONFIG_PATH);
  redirect(`${CONFIG_PATH}?ok=perfil-atualizado#perfil`);
}
