import type { ImportPreview, ImportRunReport, ImportSource } from "@/lib/import/types";

/**
 * Serializable state for the two `/importar` Server Actions (`useActionState`)
 * and the pure form parsing they share. Kept in `_lib` so the client
 * components can type their state without importing the `"use server"` module
 * for values.
 */

export const IMPORT_SOURCE_CHOICES = ["auto", "caixa", "alelo"] as const;
export type ImportSourceChoice = (typeof IMPORT_SOURCE_CHOICES)[number];

export const MAX_CSV_CHARS = 500_000;

export interface PreviewActionState {
  status: "idle" | "error" | "ready";
  message?: string;
  preview?: ImportPreview;
  /** Raw CSV kept in state so the confirm form can repost it as a hidden field. */
  csv?: string;
  source?: ImportSource;
  filename?: string;
}

export interface ConfirmActionState {
  status: "idle" | "error" | "done";
  message?: string;
  report?: ImportRunReport;
}

export const INITIAL_PREVIEW_STATE: PreviewActionState = { status: "idle" };
export const INITIAL_CONFIRM_STATE: ConfirmActionState = { status: "idle" };

export function parseSourceChoice(
  raw: FormDataEntryValue | null,
): ImportSourceChoice | null {
  if (typeof raw !== "string") return null;
  return (IMPORT_SOURCE_CHOICES as readonly string[]).includes(raw)
    ? (raw as ImportSourceChoice)
    : null;
}

export function parseImportSource(raw: FormDataEntryValue | null): ImportSource | null {
  return raw === "caixa" || raw === "alelo" ? raw : null;
}

export type CsvReadResult =
  | { ok: true; csv: string; filename: string }
  | { ok: false; message: string };

function isFileLike(value: FormDataEntryValue | null): value is File {
  return (
    value !== null &&
    typeof value === "object" &&
    "text" in value &&
    typeof (value as File).text === "function"
  );
}

/**
 * Reads the CSV from the form: an uploaded file wins; otherwise the pasted
 * textarea is used. Returns a pt-BR error message when neither is usable.
 */
export async function readCsvFromForm(formData: FormData): Promise<CsvReadResult> {
  const file = formData.get("arquivo");
  if (isFileLike(file) && file.size > 0) {
    if (file.size > MAX_CSV_CHARS) {
      return {
        ok: false,
        message: `Arquivo muito grande (máximo ${Math.floor(MAX_CSV_CHARS / 1000)} KB).`,
      };
    }
    const csv = await file.text();
    if (csv.trim().length === 0) {
      return { ok: false, message: "O arquivo enviado está vazio." };
    }
    return { ok: true, csv, filename: file.name || "extrato.csv" };
  }

  const pasted = formData.get("conteudo");
  if (typeof pasted === "string" && pasted.trim().length > 0) {
    if (pasted.length > MAX_CSV_CHARS) {
      return {
        ok: false,
        message: `Texto colado muito grande (máximo ${Math.floor(MAX_CSV_CHARS / 1000)} KB).`,
      };
    }
    const nameField = formData.get("nomeArquivo");
    const filename =
      typeof nameField === "string" && nameField.trim().length > 0
        ? nameField.trim()
        : "";
    return { ok: true, csv: pasted, filename };
  }

  return {
    ok: false,
    message: "Envie um arquivo CSV ou cole o conteúdo do extrato.",
  };
}
