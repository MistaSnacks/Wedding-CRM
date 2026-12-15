import { readAll } from "./query";
import * as facts from "./guest-facts";
import { matchesGuestQuery } from "@/lib/search/guest-query";
import type { WeddingScope } from "./scope";
import type {
  HouseholdRow,
  GuestRow,
  EventRow,
  ResponseRow,
  ActivityRow,
  HouseholdFilter,
} from "@/lib/types";
import * as activity from "./activity";
import { liveResponses } from "./event-rules";
import { invalidateCache } from "@/lib/limiter";

/**
 * Overview's numbers are cached for 60s (`metrics.overview`). Clearing that
 * cache lives beside the write rather than in the server action, so no future
 * call site can add a household and leave the dashboard a minute stale.
 */
function invalidateMetrics(scope: WeddingScope): void {
  invalidateCache(`metrics:${scope.weddingId}`);
}

const HOUSEHOLD_COLS =
  "id, wedding_id, display_name, primary_contact_name, email, phone, mailing_address, invite_code, access_token, max_party_size, plus_one_slots, rsvp_status, preferred_locale, tags, internal_notes";

export type HouseholdWithGuests = HouseholdRow & { guests: GuestRow[] };

export type HouseholdDetail = HouseholdWithGuests & {
  rsvp_revision: string;
  contact_revision: string;
  events: EventRow[];
  responses: ResponseRow[];
  activity: ActivityRow[];
};

/** The public lookup and sheet matcher need only names and the contact email. */
export function entryList(scope: WeddingScope) {
  return readAll(() => scope.db.from("households")
    .select("id,display_name,email,guests(id,first_name,last_name)")
    .eq("wedding_id", scope.weddingId).eq("guests.wedding_id", scope.weddingId)
    .is("archived_at", null).order("display_name").order("id"));
}

export function list(scope: WeddingScope): Promise<HouseholdWithGuests[]> {
  return readAll(() => scope.db.from("households")
    .select(`${HOUSEHOLD_COLS}, guests(*)`)
    .eq("wedding_id", scope.weddingId).eq("guests.wedding_id", scope.weddingId)
    .is("archived_at", null).order("display_name").order("id")) as unknown as Promise<HouseholdWithGuests[]>;
}

export async function search(
  scope: WeddingScope,
  q: { text?: string; filter?: HouseholdFilter; limit?: number },
): Promise<HouseholdWithGuests[]> {
  const f = q.filter ?? "all";
  const needsReplies = ["attending", "missing_meal", "no_table"].includes(f);
  const [rows, replies, invites, seats] = await Promise.all([
    list(scope),
    needsReplies ? facts.replies(scope) : [],
    needsReplies ? facts.invites(scope) : [],
    f === "no_table" ? facts.seats(scope) : [],
  ]);
  const matching = new Set<string>();
  if (needsReplies) {
    const assigned = new Set(seats.map(facts.guestEventKey));
    for (const r of liveResponses(replies, invites, rows.flatMap(h => h.guests))) {
      if (r.attending !== "yes") continue;
      if (f === "missing_meal" && r.meal_option_id) continue;
      if (f === "no_table" && assigned.has(facts.guestEventKey(r))) continue;
      matching.add(r.guest_id);
    }
  }
  // Apply a caller's limit to matches, never to the unfiltered directory.
  return rows.filter((h) => {
    if (q.text && !matchesGuestQuery(q.text, h)) return false;
    switch (f) {
      case "pending":
        return h.rsvp_status === "pending";
      case "started":
        return h.rsvp_status === "started";
      case "declined":
        return h.rsvp_status === "declined";
      case "attending":
      case "missing_meal":
      case "no_table":
        return h.guests.some((g) => matching.has(g.id));
      case "missing_guests":
        return h.guests.length === 0;
      case "families":
        return h.guests.length >= 3;
      case "plus_ones":
        return h.plus_one_slots > 0 || h.guests.some((g) => g.origin === "plus_one");
      case "children":
        return h.guests.some((g) => g.age_type !== "adult");
      case "dietary":
        return h.guests.some((g) => g.dietary_restrictions || g.allergies);
      case "accessibility":
        return h.guests.some((g) => g.accessibility_needs);
      case "vip":
        return h.guests.some((g) => g.is_vip) || h.tags.includes("VIP");
      case "all":
        return true;
      default:
        throw new Error("Unknown household filter.");
    }
  }).slice(0, q.limit);
}

export async function getDetail(scope: WeddingScope, id: string): Promise<HouseholdDetail | null> {
  const { data, error } = await scope.db
    .from("households")
    .select(`${HOUSEHOLD_COLS}, rsvp_revision, contact_revision, guests(*)`)
    .eq("wedding_id", scope.weddingId)
    .eq("guests.wedding_id", scope.weddingId)
    .is("archived_at", null)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const household = data as unknown as HouseholdWithGuests & { rsvp_revision: string; contact_revision: string };

  const [invitesResult, repliesResult, act] = await Promise.all([
    scope.db
      .from("household_event_invites")
      .select("event_id, events(id, name, starts_at, venue_name, rsvp_enabled, seating_published_at, sort_order)")
      .eq("wedding_id", scope.weddingId)
      .eq("household_id", id),
    household.guests.length
      ? scope.db
          .from("guest_event_responses")
          .select("guest_id, event_id, attending, meal_option_id, responded_at, responded_via")
          .eq("wedding_id", scope.weddingId)
          .in("guest_id", household.guests.map((g) => g.id))
      : { data: [], error: null },
    activity.forHousehold(scope, id),
  ]);

  for (const result of [invitesResult, repliesResult]) {
    if (result.error) throw new Error(result.error.message);
  }
  const events = ((invitesResult.data ?? []) as unknown as Array<{ events: EventRow }>)
    .map((i) => i.events)
    .sort((a, b) => a.sort_order - b.sort_order);

  return {
    ...household,
    events,
    responses: (repliesResult.data ?? []) as ResponseRow[],
    activity: act,
  };
}

export async function byId(scope: WeddingScope, id: string): Promise<HouseholdRow | null> {
  const { data, error } = await scope.db
    .from("households")
    .select(HOUSEHOLD_COLS)
    .is("archived_at", null)
    .eq("wedding_id", scope.weddingId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as HouseholdRow) ?? null;
}

export async function update(
  scope: WeddingScope,
  id: string,
  patch: Partial<Pick<HouseholdRow, "display_name" | "email" | "phone" | "max_party_size" |
    "plus_one_slots" | "internal_notes" | "mailing_address">>,
  actorId: string,
  revision: string,
): Promise<"saved" | "changed" | "occupied_slots"> {
  const { data, error } = await scope.db.from("households")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("wedding_id", scope.weddingId).eq("id", id).is("archived_at", null)
    .eq("contact_revision", revision).select("id").maybeSingle();
  if (error?.message === "occupied_slots") return "occupied_slots";
  if (error) throw new Error(error.message);
  if (!data) return "changed";
  invalidateMetrics(scope);
  await activity.log(scope, {
    householdId: id,
    actorType: "admin",
    actorId,
    action: "household.updated",
    payload: { fields: Object.keys(patch) },
  });
  return "saved";
}

/** The household, its guests, open invitations and activity commit together. */
export async function createWithGuests(
  scope: WeddingScope,
  input: {
    displayName: string;
    primaryContactName?: string;
    email?: string | null;
    phone?: string | null;
    maxPartySize?: number;
    plusOneSlots?: number;
    mailingAddress?: Record<string, string> | null;
    preferredLocale?: string;
    internalNotes?: string | null;
    rsvpStatus?: "pending" | "declined";
    guests: Array<{ firstName: string; lastName: string }>;
    operationId?: string;
  },
  actorId?: string,
): Promise<{ id: string }> {
  const { operationId, ...record } = input;
  const { data, error } = await scope.db.rpc("create_household_atomic", {
    p_wedding_id: scope.weddingId,
    p_input: record,
    p_actor_id: actorId ?? null,
    p_operation_id: operationId ?? crypto.randomUUID(),
  });
  if (error) throw new Error(error.message);
  invalidateMetrics(scope);
  return { id: data as string };
}

export async function remove(scope: WeddingScope, id: string, actorId?: string): Promise<void> {
  const { data, error } = await scope.db
    .from("households")
    .delete()
    .eq("wedding_id", scope.weddingId)
    .eq("id", id)
    .select("display_name")
    .single();
  if (error) throw new Error(error.message);
  invalidateMetrics(scope);
  // Wedding-level log: the household's own activity rows cascade away with it.
  await activity.log(scope, {
    actorType: "admin",
    actorId,
    action: "household.removed",
    payload: { name: data.display_name },
  });
}
