import { signOutAction } from "@/features/auth/actions";

/**
 * The authenticated app chrome (dark only, Matrix tokens), shared by the
 * `(app)` route group and by the owner view of `/`.
 */
export function AppHeader() {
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
          <a href="/salario" className="btn-ghost tap-target whitespace-nowrap">
            Salário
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
