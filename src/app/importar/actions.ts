"use server";

import { revalidatePath } from "next/cache";
import { detectImportSource } from "@/lib/import/csv-source";
import { previewImportCsv, runImport } from "@/lib/import/server";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { requireImportarOwner } from "./_lib/owner";
import {
  type ConfirmActionState,
  type PreviewActionState,
  parseImportSource,
  parseSourceChoice,
  readCsvFromForm,
} from "./_lib/state";

/**
 * Step 1 — parse the uploaded/pasted CSV and diff it against the ledger by
 * `external_hash`. Nothing is written here.
 * Order: auth → read CSV → detect source → parse/preview via lib/import.
 */
export async function previewImportAction(
  _previous: PreviewActionState,
  formData: FormData,
): Promise<PreviewActionState> {
  const owner = await requireImportarOwner();

  const read = await readCsvFromForm(formData);
  if (!read.ok) return { status: "error", message: read.message };

  const choice = parseSourceChoice(formData.get("tipo")) ?? "auto";
  const source = choice === "auto" ? detectImportSource(read.csv) : choice;
  if (!source) {
    return {
      status: "error",
      message:
        "Cabeçalho não reconhecido. Selecione o tipo (Caixa ou Alelo) ou verifique se a primeira linha tem os nomes das colunas.",
    };
  }

  const supabase = await createSupabaseServerClient();
  try {
    const result = await previewImportCsv(supabase, {
      ownerId: owner.id,
      source,
      csv: read.csv,
      filename: read.filename,
    });
    if (!result.ok) {
      return {
        status: "error",
        message: `Não foi possível ler o CSV: ${result.message}`,
      };
    }
    return {
      status: "ready",
      preview: result.preview,
      csv: read.csv,
      source,
      filename: result.preview.filename,
    };
  } catch (error) {
    console.error("[importar] preview failed:", error);
    return {
      status: "error",
      message: "Não foi possível analisar o CSV agora. Tente novamente.",
    };
  }
}

/**
 * Step 2 — confirm: inserts only the new rows (unique external_hash), records
 * the batch in `import_batches` and reconciles open bills (§3.14). Re-sending
 * an already imported CSV inserts 0 rows and reports every line as duplicate.
 * Order: auth → validate → lib/import service under RLS → revalidate.
 */
export async function confirmImportAction(
  _previous: ConfirmActionState,
  formData: FormData,
): Promise<ConfirmActionState> {
  const owner = await requireImportarOwner();

  const csv = formData.get("conteudo");
  if (typeof csv !== "string" || csv.trim().length === 0) {
    return {
      status: "error",
      message: "Conteúdo do CSV ausente. Analise o arquivo novamente.",
    };
  }
  const source = parseImportSource(formData.get("source"));
  if (!source) {
    return { status: "error", message: "Tipo de extrato inválido." };
  }
  const filenameField = formData.get("filename");
  const filename = typeof filenameField === "string" ? filenameField : "";

  const supabase = await createSupabaseServerClient();
  try {
    const result = await runImport(supabase, {
      ownerId: owner.id,
      source,
      csv,
      filename,
    });
    if (!result.ok) {
      return {
        status: "error",
        message: `A importação falhou: ${result.message}`,
      };
    }
    revalidatePath("/importar");
    revalidatePath("/lancamentos");
    revalidatePath("/");
    return { status: "done", report: result.report };
  } catch (error) {
    console.error("[importar] confirm failed:", error);
    return {
      status: "error",
      message: "Não foi possível concluir a importação agora. Tente novamente.",
    };
  }
}
