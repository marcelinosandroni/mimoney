import { updateProfileAction } from "@/features/onboarding/actions";
import type { UserProfile } from "@/features/onboarding/domain/profile";
import {
  ProfileFields,
  profileDefaultsFrom,
} from "@/features/onboarding/ui/profile-fields";

/**
 * `/config#perfil` — edit the onboarding profile (name, age, marital status,
 * household, income, goals, notification preference). Same per-user row
 * (`user_profiles.user_id = auth.uid()`), same RLS as onboarding.
 */
export function ProfilePanel({
  profile,
  error,
}: {
  profile: UserProfile | null;
  error: boolean;
}) {
  return (
    <section
      id="perfil"
      className="card scroll-mt-24"
      aria-labelledby="profile-panel-title"
    >
      <p className="kicker">seu perfil</p>
      <h2
        id="profile-panel-title"
        className="mt-2 text-headline-md font-extrabold tracking-tight"
      >
        Dados do onboarding
      </h2>
      <p className="mt-2 max-w-2xl text-body-sm text-text-secondary">
        O assistente usa estes dados para personalizar alertas, insights e o plano de
        economia. Ficam salvos só na sua conta.
      </p>
      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          Não foi possível carregar seu perfil agora. Tente recarregar a página.
        </p>
      ) : null}
      {!profile && !error ? (
        <p className="mt-4 rounded-lg border border-border-subtle bg-surface-raised px-4 py-3 text-body-sm text-text-secondary">
          Você ainda não preencheu o perfil (pulou o onboarding). Preencha abaixo para o
          assistente conhecer seus objetivos.
        </p>
      ) : null}
      <form action={updateProfileAction} className="mt-6 flex flex-col gap-6">
        <ProfileFields
          defaults={profileDefaultsFrom(profile)}
          idPrefix="config-profile"
        />
        <div>
          <button type="submit" className="btn-primary tap-target px-5">
            Salvar perfil
          </button>
        </div>
      </form>
    </section>
  );
}
