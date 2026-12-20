import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import {
  saveOnboardingAction,
  skipOnboardingAction,
} from "@/features/onboarding/actions";
import { needsOnboarding } from "@/features/onboarding/queries";
import { ProfileFields } from "@/features/onboarding/ui/profile-fields";
import { requireOwner } from "@/lib/auth/owner";

export const metadata: Metadata = {
  title: "Boas-vindas",
  description: "Conte um pouco sobre você para o MiMoney organizar sua vida financeira.",
};

type OnboardingPageProps = {
  searchParams: Promise<{ erro?: string | string[] }>;
};

/**
 * `/onboarding` — first-login welcome flow. Only reachable when the signed-in
 * user has no profile AND no financial data (both read under RLS). Once the
 * profile exists (saved or skipped) it never shows again.
 */
export default function OnboardingPage({ searchParams }: OnboardingPageProps) {
  return (
    <div className="min-h-screen">
      <AppHeader current="/onboarding" />
      <Suspense fallback={<OnboardingFallback />}>
        <OnboardingContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function OnboardingFallback() {
  return (
    <main className="container-grid py-12 lg:py-20" aria-busy="true">
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-5 h-10 w-72 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-8 h-96 w-full animate-pulse rounded-xl bg-surface-raised" />
    </main>
  );
}

async function OnboardingContent({ searchParams }: OnboardingPageProps) {
  const owner = await requireOwner();
  const stillNeedsOnboarding = await needsOnboarding();
  if (!stillNeedsOnboarding) redirect("/");

  const params = await searchParams;
  const erro = Array.isArray(params.erro) ? params.erro[0] : params.erro;
  const firstName = owner.email.split("@")[0] ?? "";

  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="kicker">
        <span className="status-dot" aria-hidden="true" />
        boas-vindas
      </p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        Vamos organizar sua vida financeira.
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
        Olá{firstName ? `, ${firstName}` : ""}. Responda rapidinho (2 minutos) — o
        assistente usa esses dados para entender sua rotina e sugerir planos com os seus
        números. Você pode pular e preencher depois em Config.
      </p>

      {erro ? (
        <p
          role="alert"
          className="mt-6 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          {erro}
        </p>
      ) : null}

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <form action={saveOnboardingAction} className="card flex flex-col gap-6">
          <ProfileFields idPrefix="onboarding" />
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn-primary tap-target px-5">
              Salvar e abrir meu painel
            </button>
            <button
              type="submit"
              formAction={skipOnboardingAction}
              formNoValidate
              className="btn-ghost tap-target px-4"
            >
              Pular por agora
            </button>
          </div>
        </form>

        <aside className="card h-fit">
          <p className="kicker">o que muda</p>
          <ul className="mt-4 flex flex-col gap-3 text-body-sm text-text-secondary">
            <li>O assistente sabe seu nome, sua casa e seus objetivos.</li>
            <li>Alertas de contas e gastos usam apenas os seus dados reais.</li>
            <li>Nada é compartilhado entre contas — cada perfil só vê o próprio.</li>
          </ul>
        </aside>
      </div>
    </main>
  );
}
