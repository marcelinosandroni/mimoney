/**
 * The site header.
 *
 * Lives in `src/components/`, not in `src/shared/ui/`: `shared/` is the design
 * system (domain-neutral), and this is app chrome — it names the product and
 * the routes, which only this app knows. SDD/ARCHITECTURE.md §2.
 *
 * Sticky and translucent on purpose: on a page as short as a landing page it
 * is mostly furniture, but the visitor who scrolls must always see the way
 * into the app. Dark only — no theme control, because there is only one
 * palette (Matrix).
 */
export function SiteHeader() {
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

        {/*
          The nav scrolls instead of wrapping on a phone: labels plus the brand
          and the CTA do not fit 390px, and a second row would double the
          header height. The mask fade says "there is more".
        */}
        <nav
          aria-label="Principal"
          className="nav-scroller flex items-center gap-1 overflow-x-auto"
        >
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="btn-ghost tap-target whitespace-nowrap"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-1">
          <a href="/login" className="btn-secondary tap-target whitespace-nowrap">
            Abrir app
          </a>
        </div>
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
