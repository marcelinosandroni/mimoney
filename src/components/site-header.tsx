/**
 * The site header.
 *
 * Lives in `src/components/`, not in `src/shared/ui/`: `shared/` is the design
 * system (domain-neutral), and this is app chrome — it names the product and
 * the routes, which only this app knows. SDD/ARCHITECTURE.md §2.
 *
 * Same rail as the portfolio: extrabold wordmark with the lime period, mono
 * uppercase nav links, quiet bordered CTA. On a phone the nav scrolls on its
 * own row below the brand so the CTA always fits. Dark only — no theme
 * control, because there is only one palette (Matrix).
 */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-border-subtle bg-surface-base/85 backdrop-blur-xl">
      <div className="container-grid flex flex-wrap items-center gap-x-3 gap-y-1 py-2 md:h-16 md:flex-nowrap md:py-0">
        <a
          href="/"
          className="tap-target shrink-0 text-2xl font-extrabold leading-none tracking-tight text-text-primary md:text-headline-lg"
        >
          MiMoney<span className="text-primary">.</span>
        </a>

        <div className="ml-auto shrink-0 md:order-last">
          <a
            href="/login"
            className="btn-secondary tap-target whitespace-nowrap px-4 text-body-sm"
          >
            Abrir app
          </a>
        </div>

        <nav
          aria-label="Principal"
          className="nav-scroller order-last -mx-1 flex w-full min-w-0 items-center gap-1 overflow-x-auto px-1 md:order-none md:w-auto md:flex-1 md:justify-center md:gap-2"
        >
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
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

/** Section links of the landing page. Keep them in sync with the page itself. */
const NAV = [
  { href: "/#produto", label: "Produto" },
  { href: "/#capacidades", label: "Capacidades" },
  { href: "/#stack", label: "Stack" },
] as const;
