/**
 * The site footer.
 *
 * One row, the product identity, the way in, and the small print — deliberately
 * thin, because the footer is metadata, not content.
 */
export function SiteFooter() {
  return (
    <footer className="border-t border-border-subtle py-10">
      <div className="container-grid flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
        <div>
          <p className="font-mono text-sm font-semibold">
            <span className="text-primary" aria-hidden="true">
              {">_"}
            </span>{" "}
            MiMoney
          </p>
          <p className="mt-2 max-w-md text-body-sm text-text-secondary">
            Controle financeiro pessoal: um ledger só, do lançamento à previsão.
          </p>
        </div>

        <nav aria-label="Rodapé" className="flex flex-wrap items-center gap-1">
          <a href="/" className="btn-ghost tap-target">
            Início
          </a>
          <a href="/login" className="btn-ghost tap-target">
            App
          </a>
        </nav>
      </div>

      <div className="container-grid mt-8">
        <p className="label-mono">MiMoney · dark only · tema Matrix</p>
      </div>
    </footer>
  );
}
