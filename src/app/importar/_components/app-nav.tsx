import { signOutAction } from "@/features/auth/actions";

/**
 * Local chrome for `/importar` (same tokens/markup as the dashboard header,
 * plus the current-page marker). Kept under the route so this task does not
 * touch shared components owned by another workstream.
 */
export function AppNav() {
  return (
    <header className="sticky top-0 z-50 border-b border-border-subtle bg-surface-raised/80 backdrop-blur-xl">
      <div className="container-grid flex h-14 items-center justify-between gap-4">
        <a
          href="/"
          className="tap-target flex items-center gap-2 font-mono text-sm font-semibold text-text-primary"
        >
          <span className="text-primary" aria-hidden="true">
            {">_"}
          </span>
          MiMoney
        </a>
        <nav aria-label="App" className="flex items-center gap-1">
          <a href="/" className="btn-ghost tap-target whitespace-nowrap">
            Dashboard
          </a>
          <a href="/lancamentos" className="btn-ghost tap-target whitespace-nowrap">
            Lançamentos
          </a>
          <a
            href="/importar"
            aria-current="page"
            className="btn-ghost tap-target whitespace-nowrap text-primary"
          >
            Importar
          </a>
          <form action={signOutAction}>
            <button type="submit" className="btn-ghost tap-target whitespace-nowrap">
              Sair
            </button>
          </form>
        </nav>
      </div>
    </header>
  );
}
