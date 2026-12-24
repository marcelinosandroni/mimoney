import {
  buildToolCurl,
  buildToolsListCurl,
  HERMES_CONFIG_SNIPPET,
  MCP_DOCS_TOOLS,
  MCP_ENDPOINT_URL,
  MCP_READ_TOOL_COUNT,
  MCP_TOKEN_PLACEHOLDER,
  MCP_WRITE_TOOL_COUNT,
  type McpDocTool,
} from "../_lib/mcp-docs";

const CODE_BLOCK =
  "mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-border-subtle bg-surface-base p-4 font-mono text-body-sm text-text-secondary";

function ToolCard({ tool }: { tool: McpDocTool }) {
  return (
    <li className="rounded-xl border border-border-subtle bg-surface-overlay p-4">
      <div className="flex flex-wrap items-center gap-2">
        <code className="font-mono text-body-sm font-semibold text-primary">
          {tool.name}
        </code>
        <span className={tool.scope === "read" ? "chip chip-active" : "chip"}>
          {tool.scope}
        </span>
      </div>
      <p className="mt-2 text-body-sm text-text-secondary">{tool.description}</p>
      <details className="mt-2">
        <summary className="label-mono tap-target cursor-pointer select-none hover:text-primary">
          exemplo curl
        </summary>
        <pre className={CODE_BLOCK}>
          <code>{buildToolCurl(tool)}</code>
        </pre>
      </details>
    </li>
  );
}

/**
 * `/config` — MCP documentation: endpoint, Bearer auth, scopes, the 24 tools
 * (10 read + 14 write) with pt-BR descriptions and curl examples, and the Hermes
 * client snippet. Endpoint is the production URL (`mimoney.marcelinosandroni.com`).
 */
export function McpDocs() {
  const readTools = MCP_DOCS_TOOLS.filter((tool) => tool.scope === "read");
  const writeTools = MCP_DOCS_TOOLS.filter((tool) => tool.scope === "write");

  return (
    <section id="docs" className="card scroll-mt-20" aria-labelledby="docs-heading">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="label-mono">servidor MCP</p>
          <h2 id="docs-heading" className="mt-2 text-headline-sm">
            Documentação do MCP
          </h2>
        </div>
        <p className="label-mono">
          {MCP_READ_TOOL_COUNT} read · {MCP_WRITE_TOOL_COUNT} write ·{" "}
          {MCP_DOCS_TOOLS.length} tools
        </p>
      </div>

      <p className="mt-3 max-w-3xl text-body-md text-text-secondary">
        As mesmas regras do app, expostas por Streamable HTTP em{" "}
        <code className="font-mono text-text-primary">{MCP_ENDPOINT_URL}</code>. Toda
        chamada leva <code className="font-mono">Authorization: Bearer</code> com um token
        criado acima: sem token, token inválido ou revogado → 401; escopo insuficiente
        (token <span className="font-mono">read</span> chamando tool{" "}
        <span className="font-mono">write</span>) → 403. Tools de escrita exigem{" "}
        <code className="font-mono">idempotency_key</code> e aceitam{" "}
        <code className="font-mono">dry_run</code>.
      </p>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          <h3 className="label-mono">Listar as tools (tools/list)</h3>
          <pre className={CODE_BLOCK}>
            <code>{buildToolsListCurl()}</code>
          </pre>
        </div>
        <div className="min-w-0">
          <h3 className="label-mono">Chamar uma tool (tools/call)</h3>
          <pre className={CODE_BLOCK}>
            <code>{buildToolCurl(MCP_DOCS_TOOLS[0] as McpDocTool)}</code>
          </pre>
        </div>
      </div>

      <p className="mt-4 text-body-sm text-text-secondary">
        Substitua <code className="font-mono">{MCP_TOKEN_PLACEHOLDER}</code> pelo token em
        claro mostrado na criação. O header{" "}
        <code className="font-mono">Accept: application/json, text/event-stream</code> é
        exigido pelo transporte Streamable HTTP.
      </p>

      <div className="mt-8">
        <h3 className="text-headline-sm">Tools de leitura (escopo read)</h3>
        <ul className="mt-3 grid gap-3 lg:grid-cols-2">
          {readTools.map((tool) => (
            <ToolCard key={tool.name} tool={tool} />
          ))}
        </ul>
      </div>

      <div className="mt-8">
        <h3 className="text-headline-sm">Tools de escrita (escopo write)</h3>
        <p className="mt-2 text-body-sm text-text-secondary">
          Um token <span className="font-mono">write</span> inclui{" "}
          <span className="font-mono">read</span>. Toda chamada fica registrada em{" "}
          <span className="font-mono">audit_log</span> (tool, token, parâmetros resumidos
          e resultado).
        </p>
        <ul className="mt-3 grid gap-3 lg:grid-cols-2">
          {writeTools.map((tool) => (
            <ToolCard key={tool.name} tool={tool} />
          ))}
        </ul>
      </div>

      <div className="mt-8">
        <h3 className="label-mono">Cliente Hermes (config.yaml)</h3>
        <pre className={CODE_BLOCK}>
          <code>{HERMES_CONFIG_SNIPPET}</code>
        </pre>
      </div>
    </section>
  );
}
