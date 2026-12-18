"use client";

export default function LancamentosError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="container-grid py-10 lg:py-14">
      <p className="label-mono">erro</p>
      <h1 className="mt-3 text-headline-lg">Não foi possível carregar os lançamentos</h1>
      <p className="mt-2 max-w-2xl text-body-md text-text-secondary">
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
