/**
 * Supabase-backed `ImportWriteSource` for the MCP import tool (TASK-4.5).
 *
 * Server-only: delegates to the SAME `lib/import/server` service used by the
 * `/importar` flow (no rule duplicated): `previewImportCsv` for `dry_run` and
 * `runImport` for real imports (dedupe by external_hash, import_batches and
 * §3.14 galinhas reconciliation). Every query is scoped by the token owner.
 */

import "server-only";

import { previewImportCsv, runImport } from "@/lib/import/server";
import { supabaseAdmin } from "@/lib/server/supabase/admin";
import type {
  ImportPreviewOutcome,
  ImportRunOutcome,
  ImportWriteSource,
} from "./write-import";

export function createSupabaseImportWriteSource(): ImportWriteSource {
  return {
    async preview(ownerId, input): Promise<ImportPreviewOutcome> {
      const result = await previewImportCsv(supabaseAdmin, {
        ownerId,
        source: input.source,
        csv: input.csv,
        filename: input.filename,
      });
      return result.ok
        ? { ok: true, preview: result.preview }
        : { ok: false, message: result.message };
    },

    async run(ownerId, input): Promise<ImportRunOutcome> {
      const result = await runImport(supabaseAdmin, {
        ownerId,
        source: input.source,
        csv: input.csv,
        filename: input.filename,
      });
      return result.ok
        ? { ok: true, report: result.report }
        : { ok: false, message: result.message };
    },
  };
}
