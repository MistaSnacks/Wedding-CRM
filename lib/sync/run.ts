import { DEFAULT_WEDDING_ID, type WeddingScope } from "@/lib/data/scope";
import { isDeepStrictEqual } from "node:util";
import * as households from "@/lib/data/households";
import * as submissions from "@/lib/data/submissions";
import { env } from "@/lib/env";
import { autoMatchByEmail, type MatchCandidateInput } from "./match";
import { resolveHouseholdPatch } from "./apply";
import {
  SheetAccessError,
  googleSheetReader,
  parseSubmission,
  rowKey,
  type SheetReader,
} from "./sheet";

export type SyncResult = {
  read: number;
  inserted: number;
  autoApplied: number;
  pending: number;
  /** Present on a dry run: what a real run would have auto-applied. */
  preview?: Array<{ name: string; householdName: string; fields: string[] }>;
};

/**
 * A sheet that reads empty when it previously had rows is an outage — revoked
 * sharing, a renamed tab, a cleared sheet — not "no new responses". Treating it
 * as success would hide exactly the failure we most need to hear about.
 */
export function assertNotSuddenlyEmpty(rowsRead: number, knownRows: number): void {
  if (rowsRead === 0 && knownRows > 0) {
    throw new SheetAccessError(
      "The Save-the-Date sheet came back empty, but we've read responses from it before. Nothing was changed — check that the sheet is still shared with us and the tab still exists.",
      "shape",
    );
  }
}

/**
 * Whether the job may decide this row on its own.
 *
 * Yes for a row we've never seen, and for one still waiting that nobody has
 * ruled on. No for anything a human has already resolved — including a row
 * they resolved and then undid, which is back in the inbox precisely because
 * they want to decide it differently.
 */
export function isOpenForAutoApply(
  seen: { status: string; everResolved: boolean } | undefined,
): boolean {
  if (!seen) return true;
  return seen.status === "pending" && !seen.everResolved;
}

/** Everything the matcher compares against, flattened once per run. */
export async function loadCandidatePool(scope: WeddingScope): Promise<MatchCandidateInput[]> {
  const rows = await households.entryList(scope);
  return rows.flatMap((h) =>
    h.guests.map((g) => ({
      guestId: g.id,
      firstName: g.first_name,
      lastName: g.last_name,
      householdId: h.id,
      householdName: h.display_name,
      householdEmail: h.email,
    })),
  );
}

/**
 * Reconciles the whole sheet, every run.
 *
 * Not a delta: a delta would need durable cursor state and would silently lose
 * a week if an invocation were skipped. Vercel cron delivery is best-effort, so
 * the job is written to be re-runnable instead — `row_key` makes a second pass
 * over the same rows a no-op, a double-fire changes nothing, and a missed week
 * is picked up by the next run.
 */
export async function runSync(
  scope: WeddingScope,
  reader: SheetReader,
  opts: { actorId?: string; dryRun?: boolean } = {},
): Promise<SyncResult> {
  // The sole configured sheet belongs to the default wedding, including previews.
  if (scope.weddingId !== DEFAULT_WEDDING_ID) {
    throw new SheetAccessError("No Save-the-Date sheet is configured for this wedding.", "auth");
  }
  const rows = await reader();
  const known = await submissions.listKeys(scope);

  assertNotSuddenlyEmpty(rows.length, known.size);

  const unique = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = rowKey(row);
    const previous = unique.get(key);
    if (previous && !isDeepStrictEqual(previous, row)) {
      throw new SheetAccessError("Two rows share a name, email and timestamp but have different values. Resolve the conflict before you sync.", "shape");
    }
    unique.set(key, row);
  }
  const keyed = Array.from(unique, ([key, row]) => ({ key, row }));
  const changes = keyed.filter(r => !isDeepStrictEqual(known.get(r.key)?.raw, r.row));

  let inserted = 0;
  let current = known;
  if (!opts.dryRun && changes.length) {
    inserted = await submissions.upsertMany(
      scope,
      changes.map((r) => ({ rowKey: r.key, raw: r.row, receivedAt: null })),
    );
    current = await submissions.listKeys(scope);
  }

  // Auto-apply considers newly-seen rows and rows still waiting that no human
  // has ever ruled on. A row someone resolved and then undid stays in the inbox
  // for them to decide again, but the job will not quietly re-apply the
  // decision they just reversed.
  const open = keyed.filter(({ key, row }) => {
    const stored = current.get(key);
    return isOpenForAutoApply(stored) && (!stored || isDeepStrictEqual(stored.raw, row));
  });
  // Only the inbox needs fuzzy name scores. The automatic path uses identity alone.
  const match = autoMatchByEmail(open.length ? await loadCandidatePool(scope) : []);

  let autoApplied = 0;
  const preview: NonNullable<SyncResult["preview"]> = [];

  for (const { row, key } of open) {
    const parsed = parseSubmission(row);
    const decision = match(parsed.email);
    if (!decision) continue;
    const id = current.get(key)?.id;
    if (!opts.dryRun && !id) throw new Error("Missing sheet submission after insert.");

    const detail = await households.byId(scope, decision.householdId);
    if (!detail || detail.email?.trim().toLowerCase() !== parsed.email.toLowerCase()) continue;
    const { patch, applied } = resolveHouseholdPatch(detail, parsed);

    if (opts.dryRun) {
      preview.push({
        name: `${parsed.first} ${parsed.last}`.trim(),
        householdName: detail.display_name,
        fields: Object.keys(patch),
      });
      autoApplied += 1;
      continue;
    }

    if (id && await submissions.decide(scope, { id, raw: row, resolved_at: null }, "auto", opts.actorId,
      { householdId: decision.householdId, applied })) autoApplied += 1;
  }

  return {
    read: rows.length,
    inserted,
    autoApplied,
    pending: opts.dryRun
      ? open.length - autoApplied
      : (await submissions.listByStatus(scope, "pending")).length,
    ...(opts.dryRun ? { preview } : {}),
  };
}

/** The configured live reader, or null when the service account isn't set up yet. */
export function configuredReader(): SheetReader | null {
  const e = env();
  if (!e.GOOGLE_SERVICE_ACCOUNT_EMAIL || !e.GOOGLE_PRIVATE_KEY || !e.SAVE_THE_DATE_SHEET_ID) return null;
  return googleSheetReader({
    clientEmail: e.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    privateKey: e.GOOGLE_PRIVATE_KEY,
    sheetId: e.SAVE_THE_DATE_SHEET_ID,
    range: e.SAVE_THE_DATE_RANGE,
  });
}
