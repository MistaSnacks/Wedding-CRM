import { requireEditorPage } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import * as events from "@/lib/data/events";
import { invites } from "@/lib/data/guest-facts";
import { readAll } from "@/lib/data/query";
import { EventsScreen, type EventView } from "@/components/admin/events/EventsScreen";
import type { HouseholdView } from "@/components/admin/events/InvitePicker";
import { formatWhen, toFields } from "@/components/admin/events/when";

export const dynamic = "force-dynamic";

/**
 * `requireEditorPage()` redirects a viewer to the overview. `requireEditor()`
 * is the action gate and throws — using it on a page once took down the whole
 * admin for viewer-role accounts, since there is no error boundary here.
 */
export default async function EventsPage() {
  const admin = await requireEditorPage();
  const scope = forWedding(admin.weddingId);

  const [rows, wedding, householdRows, inviteRows, replyRows] = await Promise.all([
    events.list(scope),
    scope.db.from("weddings").select("timezone").eq("id", scope.weddingId).single(),
    readAll(() => scope.db.from("households")
      .select("id, display_name, tags, guests(id, first_name, last_name)")
      .eq("wedding_id", scope.weddingId).eq("guests.wedding_id", scope.weddingId)
      .is("archived_at", null).order("display_name").order("id")),
    invites(scope),
    readAll(() => scope.db.from("guest_event_responses")
      .select("event_id, guest_id").eq("wedding_id", scope.weddingId)
      .neq("attending", "pending").order("guest_id").order("event_id")),
  ]);
  if (wedding.error) throw new Error("Could not load the event time zone.");

  const timeZone: string = wedding.data?.timezone ?? "America/Los_Angeles";
  const active = new Set(householdRows.map((h) => h.id));
  const invitedByEvent = new Map<string, string[]>();
  for (const invite of inviteRows) {
    if (!active.has(invite.household_id)) continue;
    const list = invitedByEvent.get(invite.event_id);
    if (list) list.push(invite.household_id);
    else invitedByEvent.set(invite.event_id, [invite.household_id]);
  }

  // Keep replies from formerly invited households visible in the event summary.
  const householdOfGuest = new Map<string, string>();
  for (const h of householdRows) {
    for (const g of h.guests ?? []) householdOfGuest.set(g.id, h.id);
  }
  const repliedByEvent = new Map<string, Set<string>>();
  for (const reply of replyRows) {
    const household = householdOfGuest.get(reply.guest_id);
    if (!household) continue;
    const set = repliedByEvent.get(reply.event_id) ?? new Set<string>();
    set.add(household);
    repliedByEvent.set(reply.event_id, set);
  }

  const households: HouseholdView[] = householdRows.map((h) => ({
    id: h.id,
    name: h.display_name,
    people: (h.guests ?? [])
      .map((g) => `${g.first_name} ${g.last_name}`.trim())
      .join(", "),
    tags: h.tags ?? [],
  }));

  // Dates are formatted and split here, in the wedding's timezone, so no date
  // arithmetic ships to the browser and a time always means the time at the venue.
  const views: EventView[] = rows.map((event) => {
    const fields = toFields(event.starts_at, timeZone);
    const invitedIds = invitedByEvent.get(event.id) ?? [];
    const invitedSet = new Set(invitedIds);
    const repliedIds = repliedByEvent.get(event.id) ?? new Set<string>();
    return {
      id: event.id,
      revision: event.edit_revision,
      name: event.name,
      whenLabel: formatWhen(event.starts_at, timeZone),
      dateField: fields.date,
      timeField: fields.time,
      endsAt: event.ends_at,
      venueName: event.venue_name ?? "",
      venueAddress: event.venue_address ?? "",
      dressCode: event.dress_code ?? "",
      everyone: event.visibility === "all",
      rsvpEnabled: event.rsvp_enabled,
      replied: repliedIds.size,
      repliedNotInvited: [...repliedIds].filter((id) => !invitedSet.has(id)).length,
      invitedHouseholdIds: invitedIds,
    };
  });

  return <EventsScreen events={views} households={households} />;
}
