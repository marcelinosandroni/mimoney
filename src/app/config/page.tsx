import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { AccountsPanel } from "./_components/accounts-panel";
import { AiPanel } from "./_components/ai-panel";
import { AuditPanel } from "./_components/audit-panel";
import { CategoriesPanel } from "./_components/categories-panel";
import { ConfigNav } from "./_components/config-nav";
import { McpDocs } from "./_components/mcp-docs";
import { ProfilePanel } from "./_components/profile-panel";
import { TokensPanel } from "./_components/tokens-panel";
import { requireConfigOwner } from "./_lib/owner";
import { loadConfigData } from "./_lib/queries";
import { resolveConfigFlash } from "./_lib/schema";

export const metadata: Metadata = {
  title: "Config",
  description:
    "Contas, categorias, provedor de IA do assistente, tokens do MCP e documentação das tools — configuração do MiMoney.",
};

type ConfigPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * `/config` — accounts (name/usable/outside_balance), categories
 * (activate/deactivate), MCP tokens (create once / list / revoke) and the MCP
 * docs (plan §5 / §6 / TASK-6.4). The async gate (owner, cookies, RLS reads)
 * sits behind Suspense because `cacheComponents` requires a boundary.
 */
export default function ConfigPage({ searchParams }: ConfigPageProps) {
  return (
    <div className="min-h-screen">
      <AppHeader current="/config" />
      <Suspense fallback={<ConfigFallback />}>
        <ConfigContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function ConfigFallback() {
  return (
    <main
      className="container-grid py-12 lg:py-20"
      aria-busy="true"
      aria-label="Carregando configuração"
    >
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-5 h-10 w-72 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-8 h-56 w-full animate-pulse rounded-xl bg-surface-raised" />
      <div className="mt-4 h-64 w-full animate-pulse rounded-xl bg-surface-raised" />
    </main>
  );
}

async function ConfigContent({ searchParams }: ConfigPageProps) {
  const owner = await requireConfigOwner();
  const params = await searchParams;
  const flash = resolveConfigFlash(firstParam(params.ok), firstParam(params.erro));
  const data = await loadConfigData(owner.id);

  return (
    <main className="container-grid py-12 lg:py-20">
      <p className="kicker">configuração</p>
      <h1 className="mt-5 text-display-hero-mobile font-extrabold tracking-tight text-balance">
        Configurações e MCP
      </h1>
      <p className="mt-4 max-w-2xl text-body-lg text-text-secondary">
        Ajuste contas e categorias, crie ou revogue tokens do servidor MCP e consulte a
        documentação das tools — tudo sob a mesma sessão e as mesmas regras do app.
      </p>

      <ConfigNav />

      {flash ? (
        <p
          role={flash.tone === "ok" ? "status" : "alert"}
          className={
            flash.tone === "ok"
              ? "mt-6 rounded-lg border border-primary/40 bg-primary/10 px-4 py-3 text-body-sm text-primary"
              : "mt-6 rounded-lg border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
          }
        >
          {flash.message}
        </p>
      ) : null}

      <div className="mt-10 flex flex-col gap-6">
        <ProfilePanel profile={data.profile} error={data.profileError} />
        <AiPanel ai={data.ai} error={data.aiError} />
        <AccountsPanel accounts={data.accounts} error={data.accountsError} />
        <CategoriesPanel categories={data.categories} error={data.categoriesError} />
        <TokensPanel tokens={data.tokens} error={data.tokensError} />
        <AuditPanel rows={data.audit} error={data.auditError} />
        <McpDocs />
      </div>
    </main>
  );
}
