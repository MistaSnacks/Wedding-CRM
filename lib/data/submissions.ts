import { readAll } from "./query";
import { invalidateCache } from "@/lib/limiter";
import type { WeddingScope } from "./scope";
import type { SheetSubmissionRow, SheetSubmissionStatus } from "@/lib/types";

const COLUMNS =
  "id, wedding_id, source, row_key, raw, received_at, status, household_id, applied, resolved_by, resolved_at, created_at";

export type NewSubmission = {
  rowKey: string;
  raw: Record<string, string>;
  receivedAt: string | null;
};

/** A changed answer under the same key returns to human review with a history. */
export async function upsertMany(scope: WeddingScope, rows: NewSubmission[]): Promise<number> {
  if (!rows.length) return 0;
  const { data, error } = await scope.db.rpc("ingest_sheet_rows", { p_wedding: scope.weddingId, p_rows: rows });
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Row keys already stored, with the state of each — the basis for "what's new".
 *
 * `everResolved` is what makes undo stick: an undone item goes back to
 * `pending` so it can be decided again, but the sync must not quietly re-apply
 * the decision a human just reversed.
 */
export async function listKeys(
  scope: WeddingScope,
) {
  const rows = await readAll<Pick<SheetSubmissionRow, "id" | "row_key" | "status" | "resolved_at" | "raw">>(
    () => scope.db.from("sheet_submissions").select("id,row_key,status,resolved_at,raw")
      .eq("wedding_id", scope.weddingId).eq("source", "save_the_date").order("id"),
  );
  return new Map(rows.map(r => [r.row_key, {
    id: r.id, status: r.status, everResolved: r.resolved_at !== null, raw: r.raw,
  }]));
}

export function listByStatus(scope: WeddingScope, status: SheetSubmissionStatus) {
  return readAll<SheetSubmissionRow>(() => scope.db.from("sheet_submissions").select(COLUMNS)
    .eq("wedding_id", scope.weddingId).eq("status", status)
    .order("received_at", { ascending: true, nullsFirst: false }).order("id"));
}

/** Resolved items that wrote something — the reversible activity list. */
export async function listApplied(scope: WeddingScope): Promise<SheetSubmissionRow[]> {
  const { data, error } = await scope.db
    .from("sheet_submissions")
    .select(COLUMNS)
    .eq("wedding_id", scope.weddingId)
    .in("status", ["matched", "created"])
    .order("resolved_at", { ascending: false })
    .limit(12);
  if (error) throw new Error(error.message);
  return (data ?? []) as SheetSubmissionRow[];
}

export async function byId(scope: WeddingScope, id: string): Promise<SheetSubmissionRow | null> {
  const { data, error } = await scope.db
    .from("sheet_submissions")
    .select(COLUMNS)
    .eq("wedding_id", scope.weddingId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SheetSubmissionRow) ?? null;
}

/** Check the reviewed version, edit the household and store undo data in one transaction. */
export async function decide(scope: WeddingScope, row: Pick<SheetSubmissionRow, "id" | "resolved_at" | "raw">,
  action: "match" | "create" | "undo" | "ignore" | "auto", actorId?: string,
  options: { householdId?: string; applied?: SheetSubmissionRow["applied"]; create?: Record<string, unknown> } = {},
): Promise<boolean> {
  const { data, error } = await scope.db.rpc("decide_sheet_row", {
    p_wedding: scope.weddingId, p_id: row.id, p_version: row.resolved_at, p_raw: row.raw,
    p_household: options.householdId ?? null, p_action: action, p_applied: options.applied ?? {},
    p_actor: actorId ?? null, p_new: options.create ?? null,
  });
  if (error) throw new Error(error.message);
  if (data) invalidateCache(`metrics:${scope.weddingId}`);
  return data === true;
}
