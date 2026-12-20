const SECTIONS = [
  { href: "#perfil", label: "Perfil" },
  { href: "#ia", label: "Assistente IA" },
  { href: "#contas", label: "Contas" },
  { href: "#categorias", label: "Categorias" },
  { href: "#tokens", label: "Tokens MCP" },
  { href: "#docs", label: "Documentação MCP" },
] as const;

/** In-page section navigation for `/config` (anchors, SSR-friendly). */
export function ConfigNav() {
  return (
    <nav aria-label="Seções da configuração" className="mt-8 flex flex-wrap gap-2">
      {SECTIONS.map((section) => (
        <a key={section.href} href={section.href} className="chip tap-target px-3">
          {section.label}
        </a>
      ))}
    </nav>
  );
}
