import type { WeddingScope } from "./scope";
import type { OverviewMetrics, ResponseRow } from "@/lib/types";
import * as facts from "./guest-facts";
import { readAll } from "./query";
import { liveResponses } from "./event-rules";
import { cache } from "@/lib/limiter";

/** Each guest counts once per meal. Preserve the caller's menu order. */
export function mealCounts(
  responses: Array<{ guest_id: string; attending: string; meal_option_id: string | null }>,
  meals: Array<{ id: string; name: string; sort_order?: number }>,
): Array<{ name: string; count: number }> {
  const byMeal = new Map<string, Set<string>>();
  for (const r of responses) {
    if (r.attending !== "yes" || r.meal_option_id === null) continue;
    let guests = byMeal.get(r.meal_option_id);
    if (!guests) byMeal.set(r.meal_option_id, guests = new Set());
    guests.add(r.guest_id);
  }
  return meals.map((m) => ({ name: m.name, count: byMeal.get(m.id)?.size ?? 0 }));
}

/** A yes takes priority. Declined requires a no on every live reply. */
export function guestStanding(replies: Pick<ResponseRow, "guest_id" | "attending">[]) {
  const attending = new Set<string>(), declined = new Set<string>(), pending = new Set<string>();
  for (const r of replies) {
    if (r.attending === "yes") attending.add(r.guest_id);
    else if (r.attending === "no") declined.add(r.guest_id);
    else pending.add(r.guest_id);
  }
  for (const id of declined) {
    if (attending.has(id) || pending.has(id)) declined.delete(id);
  }
  return { attending, declined };
}

export async function overview(scope: WeddingScope): Promise<OverviewMetrics> {
  return cache(`metrics:${scope.weddingId}:overview`, 60, async () => {
    const [hh, responses, invites, ms, tables, seats] = await Promise.all([
      readAll(() => scope.db.from("households")
        .select("id,rsvp_status,guests(id,household_id,age_type,origin,dietary_restrictions,allergies,accessibility_needs)")
        .eq("wedding_id", scope.weddingId).eq("guests.wedding_id", scope.weddingId)
        .is("archived_at", null).order("id")),
      facts.replies(scope), facts.invites(scope), facts.meals(scope),
      readAll(() => scope.db.from("seating_tables").select("id").eq("wedding_id", scope.weddingId).order("id")),
      facts.seats(scope),
    ]);
    const gs = hh.flatMap(h => h.guests);
    const rs = liveResponses(responses, invites, gs);
    const seatSet = new Set(seats.map(facts.guestEventKey));
    const unseated = new Set(rs.filter(r => r.attending === "yes" && !seatSet.has(facts.guestEventKey(r))).map(r => r.guest_id));
    const { attending: attendingIds, declined: declinedIds } = guestStanding(rs);
    const responded = hh.filter((h) => h.rsvp_status === "completed" || h.rsvp_status === "declined").length;

    const byAge = (age: string) =>
      gs.filter((g) => g.age_type === age && attendingIds.has(g.id)).length;

    return {
      householdsInvited: hh.length,
      guestsInvited: gs.length,
      householdsResponded: responded,
      householdsPending: hh.filter((h) => h.rsvp_status === "pending" || h.rsvp_status === "started").length,
      guestsAttending: attendingIds.size,
      guestsDeclined: declinedIds.size,
      guestsPending: gs.length - attendingIds.size - declinedIds.size,
      completionPct: hh.length ? Math.round((responded / hh.length) * 100) : 0,
      plusOnesAdded: gs.filter((g) => g.origin === "plus_one").length,
      adultsAttending: byAge("adult"),
      childrenAttending: byAge("child"),
      infantsAttending: byAge("infant"),
      mealCounts: mealCounts(rs, ms),
      dietaryCount: gs.filter((g) => g.dietary_restrictions || g.allergies).length,
      accessibilityCount: gs.filter((g) => g.accessibility_needs).length,
      tablesCount: tables.length,
      guestsWithoutTable: unseated.size,
    };
  });
}
