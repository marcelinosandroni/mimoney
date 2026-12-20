import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "@/features/auth/ui/login-form";
import { safeNextPath } from "@/lib/auth/routes";

export const metadata: Metadata = {
  title: "Entrar",
  description: "Entre no MiMoney com um magic link enviado por e-mail.",
};

const ERROR_MESSAGES: Record<string, string> = {
  "link-invalido": "O link de acesso expirou ou é inválido. Peça um novo.",
};

type LoginSearchParams = Promise<{ erro?: string; next?: string }>;

export default function LoginPage({ searchParams }: { searchParams: LoginSearchParams }) {
  return (
    <main className="container-grid flex min-h-screen items-center justify-center py-16">
      <div className="w-full max-w-md">
        <p className="status-pill">
          <span className="status-dot" aria-hidden="true" />
          acesso por e-mail
        </p>
        <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight lg:text-headline-lg">
          Entrar no MiMoney.
        </h1>
        <p className="mt-3 text-body-md text-text-secondary">
          Digite seu e-mail e enviamos um magic link para entrar, sem senha. Cada conta vê
          apenas os próprios dados.
        </p>

        <div className="card mt-8">
          <Suspense fallback={<div className="h-40 animate-pulse" aria-hidden="true" />}>
            <LoginPanel searchParams={searchParams} />
          </Suspense>
        </div>

        <a href="/" className="btn-ghost tap-target mt-6">
          {"<"} Voltar ao início
        </a>
      </div>
    </main>
  );
}

async function LoginPanel({ searchParams }: { searchParams: LoginSearchParams }) {
  const params = await searchParams;
  const error = params.erro ? ERROR_MESSAGES[params.erro] : undefined;
  const next = safeNextPath(params.next);

  return (
    <>
      {error ? (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      ) : null}
      <LoginForm next={next} />
    </>
  );
}
