"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { formatCents, formatIsoDate } from "@/lib/format/currency";
import type { ImportPreview, ImportRunReport, PreviewRow } from "@/lib/import/types";
import { Badge } from "@/shared/ui/badge";
import {
  type ConfirmActionState,
  INITIAL_CONFIRM_STATE,
  INITIAL_PREVIEW_STATE,
  type PreviewActionState,
} from "../_lib/state";
import { confirmImportAction, previewImportAction } from "../actions";

function SubmitButton({
  idleLabel,
  pendingLabel,
  disabled,
}: {
  idleLabel: string;
  pendingLabel: string;
  disabled?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="btn-primary tap-target"
      disabled={pending || disabled}
      aria-busy={pending}
    >
      {pending ? pendingLabel : idleLabel}
    </button>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: "primary" | "muted" | "error";
}) {
  const toneClass =
    tone === "primary"
      ? "text-primary"
      : tone === "error"
        ? "text-error"
        : tone === "muted"
          ? "text-text-secondary"
          : "text-text-primary";
  return (
    <div className="rounded-md border border-border-subtle bg-surface-raised px-3 py-2">
      <dt className="label-mono">{label}</dt>
      <dd className={`mt-1 font-mono text-headline-sm ${toneClass}`}>{value}</dd>
    </div>
  );
}

function SampleStatus({ row }: { row: PreviewRow }) {
  return row.status === "nova" ? (
    <Badge variant="accent">nova</Badge>
  ) : (
    <Badge variant="quiet">duplicada</Badge>
  );
}

function SampleTable({ rows }: { rows: PreviewRow[] }) {
  return (
    <>
      <div className="hidden overflow-x-auto lg:block">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-border-prominent">
              <th scope="col" className="label-mono py-2 pr-3">
                Linha
              </th>
              <th scope="col" className="label-mono py-2 pr-3">
                Data
              </th>
              <th scope="col" className="label-mono py-2 pr-3">
                Descrição
              </th>
              <th scope="col" className="label-mono py-2 pr-3">
                Categoria
              </th>
              <th scope="col" className="label-mono py-2 pr-3 text-right">
                Valor
              </th>
              <th scope="col" className="label-mono py-2">
                Situação
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={`${row.sourceRow}-${row.status}`}
                className="border-b border-border-subtle"
              >
                <td className="whitespace-nowrap py-2 pr-3 font-mono text-body-sm text-text-secondary">
                  {row.sourceRow}
                </td>
                <td className="whitespace-nowrap py-2 pr-3 font-mono text-body-sm text-text-secondary">
                  {formatIsoDate(row.occurredOn)}
                </td>
                <td className="max-w-sm py-2 pr-3 text-body-sm text-text-primary">
                  <span className="break-words">{row.description}</span>
                </td>
                <td className="py-2 pr-3 text-body-sm text-text-secondary">
                  {row.category}
                </td>
                <td
                  className={`whitespace-nowrap py-2 pr-3 text-right font-mono text-body-sm ${
                    row.direction === "in" ? "text-primary" : "text-error"
                  }`}
                >
                  {row.direction === "in" ? "+" : "−"} {formatCents(row.amountCents)}
                </td>
                <td className="whitespace-nowrap py-2">
                  <SampleStatus row={row} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 lg:hidden">
        {rows.map((row) => (
          <li
            key={`${row.sourceRow}-${row.status}`}
            className="rounded-lg border border-border-subtle bg-surface-raised p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="label-mono">
                  linha {row.sourceRow} · {formatIsoDate(row.occurredOn)}
                </p>
                <p className="mt-1 break-words text-body-sm text-text-primary">
                  {row.description}
                </p>
                <p className="mt-0.5 break-words text-body-sm text-text-secondary">
                  {row.category}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <SampleStatus row={row} />
                <span
                  className={`whitespace-nowrap font-mono text-body-sm ${
                    row.direction === "in" ? "text-primary" : "text-error"
                  }`}
                >
                  {row.direction === "in" ? "+" : "−"} {formatCents(row.amountCents)}
                </span>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function previewSummaryLine(preview: ImportPreview): string {
  const sourceLabel = preview.source === "caixa" ? "Caixa" : "Alelo";
  return `${sourceLabel} · ${preview.lines} ${preview.lines === 1 ? "linha" : "linhas"} · ${preview.newCount} ${preview.newCount === 1 ? "nova" : "novas"} · ${preview.duplicateCount} ${preview.duplicateCount === 1 ? "duplicada" : "duplicadas"}`;
}

function PreviewSection({
  preview,
  csv,
  source,
  filename,
}: {
  preview: ImportPreview;
  csv: string;
  source: "caixa" | "alelo";
  filename: string;
}) {
  const [confirmState, confirmFormAction] = useActionState<ConfirmActionState, FormData>(
    confirmImportAction,
    INITIAL_CONFIRM_STATE,
  );
  const confirmLabel =
    preview.newCount === 0
      ? "Registrar lote (0 novas)"
      : `Confirmar importação (${preview.newCount} ${preview.newCount === 1 ? "nova" : "novas"})`;

  return (
    <>
      <section className="card" aria-labelledby="previa-heading">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="label-mono">prévia</p>
            <h2 id="previa-heading" className="mt-1 text-headline-sm">
              {filename}
            </h2>
          </div>
          <p className="label-mono" aria-live="polite">
            {previewSummaryLine(preview)}
          </p>
        </div>

        <dl className="mt-4 grid grid-cols-3 gap-3">
          <Stat label="Linhas" value={preview.lines} />
          <Stat label="Novas" value={preview.newCount} tone="primary" />
          <Stat label="Duplicadas" value={preview.duplicateCount} tone="muted" />
        </dl>

        <p className="mt-3 text-body-sm text-text-secondary">
          Dedupe por <span className="font-mono">external_hash</span> (sha256 da data,
          estabelecimento, tipo, valor em centavos, categoria, detalhe e cartão). Amostra
          das primeiras {preview.sample.length}{" "}
          {preview.sample.length === 1 ? "linha" : "linhas"}:
        </p>

        <div className="mt-3">
          <SampleTable rows={preview.sample} />
        </div>

        {preview.newCount === 0 ? (
          <p className="mt-4 rounded-sm border border-border-prominent bg-surface-raised px-3 py-2 text-body-sm text-text-secondary">
            Todas as linhas já estão no banco. Confirmar não insere nada: o lote fica
            registrado com 0 inseridas e {preview.duplicateCount}{" "}
            {preview.duplicateCount === 1 ? "duplicada" : "duplicadas"}.
          </p>
        ) : null}

        <form
          action={confirmFormAction}
          className="mt-4 flex flex-wrap items-center gap-3"
        >
          <input type="hidden" name="conteudo" value={csv} />
          <input type="hidden" name="source" value={source} />
          <input type="hidden" name="filename" value={filename} />
          <SubmitButton idleLabel={confirmLabel} pendingLabel="Importando…" />
          <span className="text-body-sm text-text-secondary">
            Grava as transações novas, registra o lote e concilia contas em aberto com
            saída equivalente.
          </span>
        </form>

        {confirmState.status === "error" && confirmState.message ? (
          <p
            role="alert"
            className="mt-4 rounded-sm border border-error/40 bg-error/10 px-3 py-2 text-body-sm text-error"
          >
            {confirmState.message}
          </p>
        ) : null}
      </section>

      {confirmState.status === "done" && confirmState.report ? (
        <ReportSection report={confirmState.report} />
      ) : null}
    </>
  );
}

function ReportSection({ report }: { report: ImportRunReport }) {
  const sourceLabel = report.kind === "caixa" ? "Caixa" : "Alelo";
  return (
    <section className="card" aria-labelledby="relatorio-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="label-mono">relatório do lote</p>
          <h2 id="relatorio-heading" className="mt-1 text-headline-sm">
            {report.filename}
          </h2>
        </div>
        <p className="label-mono" aria-live="polite">
          {sourceLabel}
          {report.batchId ? ` · lote ${report.batchId.slice(0, 8)}` : ""}
        </p>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Linhas" value={report.lines} />
        <Stat label="Inseridas" value={report.imported} tone="primary" />
        <Stat label="Duplicadas" value={report.duplicates} tone="muted" />
        <Stat
          label="Erros"
          value={report.errors.length}
          tone={report.errors.length > 0 ? "error" : "muted"}
        />
      </dl>

      <dl className="mt-4 grid gap-2 text-body-sm sm:grid-cols-2">
        <div>
          <dt className="label-mono">Arquivo</dt>
          <dd className="mt-0.5 break-words text-text-secondary">{report.filename}</dd>
        </div>
        <div>
          <dt className="label-mono">SHA-256</dt>
          <dd className="mt-0.5 break-all font-mono text-text-secondary">
            {report.fileSha256}
          </dd>
        </div>
      </dl>

      {report.imported === 0 &&
      report.duplicates === report.lines &&
      report.errors.length === 0 ? (
        <p className="mt-4 rounded-sm border border-primary/40 bg-primary/10 px-3 py-2 text-body-sm text-primary">
          Reimportação idempotente: 0 inseridas, {report.duplicates}{" "}
          {report.duplicates === 1 ? "duplicada" : "duplicadas"} — nada foi duplicado no
          banco.
        </p>
      ) : null}

      {report.errors.length > 0 ? (
        <div className="mt-4">
          <p className="label-mono text-error">erros ({report.errors.length})</p>
          <ul className="mt-2 flex flex-col gap-1">
            {report.errors.map((message) => (
              <li
                key={message}
                className="break-words rounded-sm border border-error/40 bg-error/10 px-3 py-2 font-mono text-body-sm text-error"
              >
                {message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-5 border-t border-border-subtle pt-4">
        <p className="label-mono">conciliação de contas (§3.14)</p>
        {report.reconciled.length > 0 ? (
          <ul className="mt-2 divide-y divide-border-subtle">
            {report.reconciled.map((bill) => (
              <li
                key={bill.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <span className="text-body-sm text-text-primary">{bill.description}</span>
                <span className="label-mono text-primary">
                  paga · saída {bill.paidTransactionId.slice(0, 8)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-body-sm text-text-secondary">
            Nenhuma conta em aberto precisou ser conciliada neste lote.
          </p>
        )}
        {report.ambiguousBills.length > 0 ? (
          <p className="mt-2 text-body-sm text-error">
            Conciliação ambígua (mais de uma saída equivalente) — revisada manualmente:{" "}
            {report.ambiguousBills.join(", ")}.
          </p>
        ) : null}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <a href="/lancamentos" className="btn-secondary tap-target">
          Ver lançamentos
        </a>
        <a href="/importar" className="btn-ghost tap-target">
          Nova importação
        </a>
      </div>
    </section>
  );
}

/**
 * Upload/paste → preview → confirm → batch report. Client only for
 * `useActionState` + pending state; every parse and write happens in the
 * Server Actions (`../actions.ts`).
 */
export function ImportFlow() {
  const [previewState, previewFormAction] = useActionState<PreviewActionState, FormData>(
    previewImportAction,
    INITIAL_PREVIEW_STATE,
  );

  return (
    <div className="flex flex-col gap-6">
      <section className="card" aria-labelledby="upload-heading">
        <p className="label-mono">passo 1</p>
        <h2 id="upload-heading" className="mt-1 text-headline-sm">
          Enviar extrato CSV
        </h2>
        <p className="mt-2 text-body-sm text-text-secondary">
          Envie o arquivo do Caixa ou do Alelo, ou cole o conteúdo. O tipo é detectado
          pelo cabeçalho (coluna <span className="font-mono">cartao</span> = Alelo); a
          prévia não grava nada.
        </p>

        <form action={previewFormAction} className="mt-4 grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="import-tipo" className="field-label">
                Tipo de extrato
              </label>
              <select id="import-tipo" name="tipo" defaultValue="auto" className="field">
                <option value="auto">Detectar pelo cabeçalho</option>
                <option value="caixa">Caixa (extrato-2026-12.csv)</option>
                <option value="alelo">Alelo (extrato-2026-alelo.csv)</option>
              </select>
            </div>

            <div>
              <label htmlFor="import-arquivo" className="field-label">
                Arquivo CSV
              </label>
              <input
                id="import-arquivo"
                name="arquivo"
                type="file"
                accept=".csv,text/csv"
                className="field file:mr-3 file:rounded-sm file:border-0 file:bg-primary/15 file:px-2 file:py-1 file:font-mono file:text-body-sm file:text-primary"
              />
            </div>
          </div>

          <div>
            <label htmlFor="import-conteudo" className="field-label">
              Ou cole o CSV
            </label>
            <textarea
              id="import-conteudo"
              name="conteudo"
              rows={5}
              spellCheck={false}
              placeholder="data,estabelecimento,tipo,valor,categoria,detalhe,fonte"
              className="field font-mono text-body-sm"
            />
            <p className="mt-1 text-body-sm text-text-secondary">
              Se um arquivo for enviado, ele tem prioridade sobre o texto colado.
            </p>
          </div>

          <div className="max-w-sm">
            <label htmlFor="import-nome" className="field-label">
              Nome do arquivo (opcional, para texto colado)
            </label>
            <input
              id="import-nome"
              name="nomeArquivo"
              type="text"
              maxLength={200}
              placeholder="extrato-2026-12.csv"
              className="field"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton idleLabel="Analisar prévia" pendingLabel="Analisando…" />
            <span className="text-body-sm text-text-secondary">
              Nada é gravado nesta etapa.
            </span>
          </div>
        </form>

        {previewState.status === "error" && previewState.message ? (
          <p
            role="alert"
            className="mt-4 rounded-sm border border-error/40 bg-error/10 px-3 py-2 text-body-sm text-error"
          >
            {previewState.message}
          </p>
        ) : null}
      </section>

      {previewState.status === "ready" &&
      previewState.preview &&
      previewState.csv &&
      previewState.source &&
      previewState.filename ? (
        <PreviewSection
          key={previewState.preview.fileSha256}
          preview={previewState.preview}
          csv={previewState.csv}
          source={previewState.source}
          filename={previewState.filename}
        />
      ) : null}
    </div>
  );
}
