import { signOutAction } from "@/features/auth/actions";

/**
 * The authenticated app chrome (dark only, Matrix tokens), shared by every
 * screen: dashboard, ledger, forecast, payroll, bills, import and config.
 *
 * Every destination lives here once. On a phone the nav scrolls horizontally
 * behind a fade mask (`.nav-scroller`) instead of wrapping or pushing the
 * brand/Sair off the header — that was the ~7px overflow at 390px.
 */
const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/lancamentos", label: "Lançamentos" },
  { href: "/previsao", label: "Previsão" },
  { href: "/salario", label: "Salário" },
  { href: "/contas", label: "Contas" },
  { href: "/importar", label: "Importar" },
  { href: "/config", label: "Config" },
] as const;

export function AppHeader({ current }: { current?: string }) {
  return (
    <header className="sticky top-0 z-50 border-b border-border-subtle bg-surface-raised/80 backdrop-blur-xl">
      <div className="container-grid flex h-14 items-center gap-3">
        <a
          href="/"
          className="tap-target flex shrink-0 items-center gap-2 font-mono text-sm font-semibold text-text-primary"
        >
          <span className="text-primary" aria-hidden="true">
            {">_"}
          </span>
          MiMoney
        </a>
        <nav
          aria-label="App"
          className="nav-scroller flex min-w-0 flex-1 items-center overflow-x-auto"
        >
          <div className="ml-auto flex w-max items-center gap-1">
            {NAV.map((item) => (
              <a
                key={item.href}
                href={item.href}
                aria-current={current === item.href ? "page" : undefined}
                className={`btn-ghost tap-target whitespace-nowrap${
                  current === item.href ? " text-primary" : ""
                }`}
              >
                {item.label}
              </a>
            ))}
          </div>
        </nav>
        <form action={signOutAction} className="shrink-0">
          <button type="submit" className="btn-ghost tap-target whitespace-nowrap">
            Sair
          </button>
        </form>
      </div>
    </header>
  );
}
