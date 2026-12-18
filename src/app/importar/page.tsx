import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { BatchHistory } from "./_components/batch-history";
import { ImportFlow } from "./_components/import-flow";
import { requireImportarOwner } from "./_lib/owner";
import { listImportBatches } from "./_lib/queries";

export const metadata: Metadata = {
  title: "Importar",
  description:
    "Importe os extratos CSV do Caixa e do Alelo com prévia, dedupe por hash e relatório do lote.",
};

/**
 * `/importar` — upload/paste CSV → preview (new vs duplicate by external_hash)
 * → confirm (transactions + import_batches + §3.14 bill reconciliation) →
 * batch report. The async gate (cookies + Supabase reads) sits behind Suspense
 * because Next 16 `cacheComponents` requires uncached data inside a boundary.
 */
export default function ImportarPage() {
  return (
    <div className="min-h-screen">
      <AppHeader current="/importar" />
      <Suspense fallback={<ImportarFallback />}>
        <ImportarContent />
      </Suspense>
    </div>
  );
}

function ImportarFallback() {
  return (
    <main
      className="container-grid py-10 lg:py-14"
      aria-busy="true"
      aria-label="Carregando importação"
    >
      <div className="h-4 w-28 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-4 h-10 w-64 animate-pulse rounded-sm bg-surface-raised" />
      <div className="mt-8 h-56 w-full animate-pulse rounded-lg bg-surface-raised" />
      <div className="mt-4 h-40 w-full animate-pulse rounded-lg bg-surface-raised" />
    </main>
  );
}

async function ImportarContent() {
  await requireImportarOwner();
  const batches = await listImportBatches(5);

  return (
    <main className="container-grid py-10 lg:py-14">
      <p className="label-mono">importação</p>
      <h1 className="mt-3 text-headline-lg">Importar extratos</h1>
      <p className="mt-2 max-w-2xl text-body-md text-text-secondary">
        Suba o CSV do Caixa ou do Alelo para ver o que é novo e o que já está no banco
        pelo hash da linha. Confirmar grava apenas as linhas novas, registra o lote e
        concilia contas em aberto que já têm saída equivalente no extrato — sem criar uma
        segunda saída.
      </p>

      <div className="mt-8 flex flex-col gap-6">
        <ImportFlow />
        <BatchHistory batches={batches} />
      </div>
    </main>
  );
}
