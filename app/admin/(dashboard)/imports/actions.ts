"use server";

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { revalidatePath } from "next/cache";
import { requireEditor } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import { commitHouseholds, loadImportContext } from "@/lib/data/imports";
import { validateCsv, type CsvMapping, type ImportContext, type RowError } from "@/lib/csv";

type CommitResult =
  | { ok: true; households: number; guests: number; replayed: boolean }
  | { ok: false; errors: RowError[] };

// Match the existing release's fingerprint, including nested mappings. CSV
// column order and file name can change without changing the import.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonical(v)).join(",") + "}";
  }
  return JSON.stringify(value);
}

/** One upload and one server validation. No client-supplied run id can be
 * paired with other rows between a successful dry run and the commit. */
export async function commitCsvImport(
  filename: string,
  rows: Record<string, string>[],
  mapping: CsvMapping,
  reviewed: ImportContext,
): Promise<CommitResult> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  const context = await loadImportContext(scope);
  if (!isDeepStrictEqual(context, reviewed) ||
      mapping.events?.some(({ eventId }) => !context.events.some((e) => e.id === eventId))) {
    return { ok: false, errors: [{ line: 0, message: "Events or meals changed. Reload this page and review the file again." }] };
  }

  const { households, errors } = validateCsv(rows, mapping, context);
  if (!households.length) {
    return { ok: false, errors: errors.length ? errors : [{ line: 0, message: "No guests to import." }] };
  }

  const fingerprint = createHash("sha256").update(canonical({ rows, mapping })).digest("hex");
  const result = await commitHouseholds(scope, filename, fingerprint, households, admin.userId);
  if (!result) {
    return { ok: false, errors: [{ line: 0, message: "The guest list could not be saved. Try again." }] };
  }
  revalidatePath("/admin/guests");
  revalidatePath("/admin");
  return { ok: true, ...result };
}
