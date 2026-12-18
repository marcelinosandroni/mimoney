export default function Loading() {
  return (
    <main
      className="container-grid py-10 lg:py-14"
      aria-busy="true"
      aria-label="Carregando lançamentos"
    >
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-4 h-10 w-64 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-8 h-48 w-full animate-pulse rounded-lg bg-surface-raised" />
      <div className="mt-4 h-64 w-full animate-pulse rounded-lg bg-surface-raised" />
    </main>
  );
}
