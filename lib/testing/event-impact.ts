import type { EventInviteFact } from "@/lib/data/event-rules";

// Reference model for the SQL reply counts. Placeholder replies disappear
// on deletion, but only actual answers count towards the household total.
export type EventResponseFact = {
  event_id: string;
  household_id: string;
  guest_id: string;
  attending: "pending" | "yes" | "no";
  meal_option_id: string | null;
};

export function deletionImpact(
  eventId: string,
  invites: EventInviteFact[],
  responses: EventResponseFact[],
) {
  const mine = responses.filter((r) => r.event_id === eventId);

  const households = new Set(
    invites.filter((i) => i.event_id === eventId).map((i) => i.household_id),
  );
  const replied = new Set(
    mine.filter((r) => r.attending !== "pending").map((r) => r.household_id),
  );
  const mealsChosen = new Set(
    mine.filter((r) => r.meal_option_id !== null).map((r) => r.guest_id),
  );

  return {
    households: households.size,
    replied: replied.size,
    mealsChosen: mealsChosen.size,
    responseRows: mine.length,
  };
}
