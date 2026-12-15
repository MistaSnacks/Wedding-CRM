import type { WeddingScope } from "./scope";
import { readAll } from "./query";
import type { ImportContext, MailingAddress } from "@/lib/csv";
import * as activity from "./activity";
import { invalidateCache } from "@/lib/limiter";
import { customAlphabet } from "nanoid";
import { randomBytes } from "crypto";

/** Unambiguous alphabet (no 0/O/1/I/L) for human-typed invite codes. */
const codeAlphabet = customAlphabet("23456789ABCDEFGHJKMNPQRSTUVWXYZ", 8);

export function newInviteCode(): string {
  const raw = codeAlphabet();
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function newAccessToken(): string {
  return randomBytes(16).toString("hex");
}

export type ImportHouseholdInput = {
  displayName: string;
  primaryContactName?: string;
  email?: string;
  phone?: string;
  maxPartySize: number;
  plusOneSlots: number;
  preferredLocale?: string;
  tags?: string[];
  mailingAddress?: MailingAddress;
  internalNotes?: string;
  notInvitedEventIds?: string[];
  guests: Array<{
    firstName: string;
    lastName: string;
    ageType?: "adult" | "child" | "infant";
    relationship?: string;
    origin?: "named" | "plus_one";
    dietaryRestrictions?: string;
    mealOptionId?: string;
    attendingByEventId?: Record<string, "pending" | "yes" | "no">;
  }>;
};

/** Keep both the lookup and its order stable from preview to commit. */
export async function loadImportContext(scope: WeddingScope): Promise<ImportContext> {
  const [events, mealOptions] = await Promise.all([
    readAll<ImportContext["events"][number]>(() => scope.db.from("events")
      .select("id, name, visibility").eq("wedding_id", scope.weddingId)
      .order("sort_order").order("id")),
    readAll<ImportContext["mealOptions"][number]>(() => scope.db.from("meal_options")
      .select("id, name, event_id").eq("wedding_id", scope.weddingId).eq("is_active", true)
      .order("sort_order").order("id")),
  ]);
  return { events, mealOptions };
}

type ImportCounts = { households: number; guests: number };

/** PostgreSQL claims a validated run atomically and only permits one
 * committed run per wedding and fingerprint, even across tabs. */
export async function commitHouseholds(
  scope: WeddingScope,
  filename: string,
  fingerprint: string,
  inputs: ImportHouseholdInput[],
  actorId: string,
): Promise<(ImportCounts & { replayed: boolean }) | null> {
  const { data: run, error: insertError } = await scope.db
    .from("imports")
    .insert({
      wedding_id: scope.weddingId,
      filename,
      status: "validated",
      source_fingerprint: fingerprint,
      actor_id: actorId,
      stats: { households: inputs.length, guests: inputs.reduce((n, h) => n + h.guests.length, 0) },
    })
    .select("id")
    .single();
  if (insertError) throw new Error(insertError.message);

  const { data, error } = await scope.db.rpc("import_households", {
    p_wedding_id: scope.weddingId,
    p_run_id: run.id,
    p_households: inputs.map((h) => ({ ...h, inviteCode: newInviteCode(), accessToken: newAccessToken() })),
  });
  if (error) {
    // A lost response can arrive after the transaction succeeded. Never
    // demote that run or erase its stats. Also recover concurrent retries.
    const failed = await scope.db.from("imports")
      .update({ status: "failed", error_report: { message: error.message } })
      .eq("wedding_id", scope.weddingId).eq("id", run.id).eq("status", "validated");
    if (failed.error) throw new Error(failed.error.message);
    const prior = await scope.db.from("imports").select("stats")
      .eq("wedding_id", scope.weddingId).eq("source_fingerprint", fingerprint)
      .eq("status", "committed").maybeSingle();
    if (prior.error) throw new Error(prior.error.message);
    if (!prior.data) return null;
    invalidateCache(`metrics:${scope.weddingId}`);
    return { ...(prior.data.stats as ImportCounts), replayed: true };
  }

  const result = data as ImportCounts;
  invalidateCache(`metrics:${scope.weddingId}`);
  await activity.log(scope, {
    actorType: "admin",
    actorId,
    action: "import.completed",
    payload: { runId: run.id, ...result },
  });
  return { ...result, replayed: false };
}
