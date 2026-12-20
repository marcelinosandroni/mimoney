import { signOutAction } from "@/features/auth/actions";

/**
 * The authenticated app chrome (dark only, carbon tokens), shared by every
 * screen: dashboard, ledger, forecast, payroll, bills, import and config.
 *
 * Mirrors the portfolio header: Manrope extrabold wordmark with the lime
 * period, mono uppercase nav links with wide tracking and a lime active
 * underline, and the sign-out control as a quiet bordered button. On a phone
 * the nav drops to its own scrollable row below the brand, exactly like the
 * portfolio rail.
 */
const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/assistente", label: "Assistente" },
  { href: "/lancamentos", label: "Lançamentos" },
  { href: "/previsao", label: "Previsão" },
  { href: "/salario", label: "Salário" },
  { href: "/contas", label: "Contas" },
  { href: "/importar", label: "Importar" },
  { href: "/config", label: "Config" },
] as const;

export function AppHeader({ current }: { current?: string }) {
  return (
    <header className="sticky top-0 z-50 border-b border-border-subtle bg-surface-base/85 backdrop-blur-xl">
      <div className="container-grid flex flex-wrap items-center gap-x-3 gap-y-1 py-2 md:h-16 md:flex-nowrap md:py-0">
        <a
          href="/"
          className="tap-target shrink-0 text-2xl font-extrabold leading-none tracking-tight text-text-primary md:text-headline-lg"
        >
          MiMoney<span className="text-primary">.</span>
        </a>

        <form action={signOutAction} className="ml-auto shrink-0 md:order-last">
          <button
            type="submit"
            className="btn-secondary tap-target whitespace-nowrap px-3 text-body-sm"
          >
            Sair
          </button>
        </form>

        <nav
          aria-label="App"
          className="nav-scroller order-last -mx-1 flex w-full min-w-0 items-center gap-1 overflow-x-auto px-1 md:order-none md:w-auto md:flex-1 md:justify-center md:gap-2"
        >
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={current === item.href ? "page" : undefined}
              className="btn-ghost tap-target min-w-11 shrink-0 whitespace-nowrap"
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>
    </header>
  );
}
