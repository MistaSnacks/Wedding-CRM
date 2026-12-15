import type { WeddingScope } from "./scope";
import type { HouseholdRow } from "@/lib/types";
import { readAll } from "./query";

export type CommType = "save_the_date" | "invitation" | "reminder" | "thank_you" | "custom";

export async function create(
  scope: WeddingScope,
  c: {
    id?: string;
    type: CommType;
    channel: "email" | "manual";
    subject?: string;
    audienceFilter?: unknown;
    sentBy?: string;
    recipients: HouseholdRow[];
  },
): Promise<{ id: string }> {
  const { data, error } = await scope.db.rpc("record_campaign", {
    p_wedding: scope.weddingId, p_id: c.id ?? null, p_type: c.type, p_channel: c.channel,
    p_subject: c.subject ?? null, p_filter: c.audienceFilter ?? null, p_actor: c.sentBy ?? null,
    p_recipients: c.recipients.map(({ id, email, access_token, invite_code, preferred_locale }) =>
      ({ id, email, access_token, invite_code, preferred_locale })),
  });
  if (error) throw new Error(error.message);
  return { id: data };
}

export async function setRecipientMessageId(
  scope: WeddingScope, commId: string, householdId: string, message: string | null,
) {
  const { error } = await scope.db.rpc("finish_recipient", {
    p_wedding: scope.weddingId, p_campaign: commId, p_household: householdId, p_message: message,
  });
  if (error) throw new Error(error.message);
}

// PostgREST exposes this SETOF function as a pageable households relation.
function audienceRows(scope: WeddingScope, name: "campaign_eligible" | "reminder_candidates") {
  return scope.db.rpc(name, { p_wedding: scope.weddingId }) as unknown as ReturnType<typeof scope.db.from>;
}

export async function eligibleIds(scope: WeddingScope) {
  const rows = await readAll<{ id: string }>(() => audienceRows(scope, "campaign_eligible").select("id").order("id"));
  return new Set(rows.map(r => r.id));
}

export async function historyForHousehold(scope: WeddingScope, householdId: string) {
  const { data, error } = await scope.db
    .from("communication_recipients")
    .select("status, updated_at, communications(type, subject, channel, sent_at)")
    .eq("wedding_id", scope.weddingId)
    .eq("household_id", householdId)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export function reminderCandidates(scope: WeddingScope) {
  return readAll<HouseholdRow>(() => audienceRows(scope, "reminder_candidates").select("*").order("id"));
}

export async function reminderCount(scope: WeddingScope): Promise<number> {
  const { data, error } = await scope.db.rpc("reminder_count", { p_wedding: scope.weddingId });
  if (error) throw new Error(error.message);
  return data;
}
