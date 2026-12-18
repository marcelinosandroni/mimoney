"use client";

export default function LancamentosError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="label-mono">erro</p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        Não foi possível carregar os lançamentos
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
        O banco de dados não respondeu como esperado. Tente novamente; se persistir,
        verifique a conexão com o Supabase.
      </p>
      {error.digest ? (
        <p className="mt-2 font-mono text-body-sm text-text-secondary">
          ref: {error.digest}
        </p>
      ) : null}
      <button
        type="button"
        onClick={() => reset()}
        className="btn-primary tap-target mt-6"
      >
        Tentar novamente
      </button>
    </main>
  );
}
