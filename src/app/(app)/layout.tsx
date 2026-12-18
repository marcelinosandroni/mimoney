import type { Metadata } from "next";
import { signOutAction } from "@/features/auth/actions";

export const metadata: Metadata = {
  title: "App",
  description: "Área autenticada do MiMoney.",
};

/**
 * The app shell — dark only, Matrix tokens.
 *
 * No theme control: the palette is fixed at `[data-theme="matrix"]` in the root
 * layout. The rail carries the brand and the single route that exists today
 * (`/app`); feature routes join it as their tasks land.
 */
export default function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="min-h-screen">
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
            <a href="/app" className="btn-ghost tap-target whitespace-nowrap">
              App
            </a>
            <form action={signOutAction}>
              <button type="submit" className="btn-ghost tap-target whitespace-nowrap">
                Sair
              </button>
            </form>
          </nav>
        </div>
      </header>
      {children}
    </div>
  );
}
