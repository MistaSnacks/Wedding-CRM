import type { AgeType, EventRow, GuestRow, MealOptionRow, ResponseRow, SubmitRsvpPayload } from "@/lib/types";

export type RsvpGuest = Pick<GuestRow, "id" | "first_name" | "last_name" | "origin" | "age_type" | "dietary_restrictions">;
export type RsvpReply = Pick<ResponseRow, "guest_id" | "event_id" | "attending" | "meal_option_id">;
export type RsvpDraft = Omit<SubmitRsvpPayload, "via">;

function eligible(meal: MealOptionRow, eventId: string, age: AgeType) {
  return (!meal.event_id || meal.event_id === eventId) && (age !== "adult" || !meal.is_kids_meal);
}

export function availableMeals(meals: MealOptionRow[], eventId: string, age: AgeType) {
  return meals.filter((m) => m.is_active && eligible(m, eventId, age));
}

type Roster = {
  guests: (RsvpGuest & { rsvp_client_id?: string | null })[];
  events: Pick<EventRow, "id">[];
  meals: MealOptionRow[];
  responses: RsvpReply[];
};

/** Every existing guest and each new plus-one must answer every enabled invitation exactly once. */
export function checkReplies(roster: Roster, draft: RsvpDraft, requireMeals = draft.complete) {
  const events = new Set(roster.events.map((event) => event.id));
  if (!roster.guests.length || !events.size) return "invitation_unavailable";

  const existing = new Map(roster.guests.map((g) => [g.id, g]));
  const added = new Set<string>();
  const meals = new Map(roster.meals.map((m) => [m.id, m]));
  const savedMeals = new Map(roster.responses.map((r) => [`${r.guest_id}:${r.event_id}`, r.meal_option_id]));
  const seen = new Map<string, Set<string>>();

  function check(person: string, age: AgeType, reply: Omit<RsvpDraft["responses"][number], "guest_id">) {
    if (!events.has(reply.event_id) || !["yes", "no"].includes(reply.attending)) return "incomplete_events";
    const answers = seen.get(person) ?? new Set<string>();
    if (answers.has(reply.event_id)) return "duplicate_guest";
    answers.add(reply.event_id);
    seen.set(person, answers);
    if (reply.attending !== "yes") return reply.meal_option_id ? "invalid_meal" : null;
    if (!reply.meal_option_id) {
      return requireMeals && availableMeals(roster.meals, reply.event_id, age).length ? "incomplete_meals" : null;
    }
    const meal = meals.get(reply.meal_option_id);
    if (!meal || !eligible(meal, reply.event_id, age)) return "invalid_meal";
    // A retired dish remains valid only for the same guest and event.
    if (!meal.is_active && savedMeals.get(`${person}:${reply.event_id}`) !== meal.id) return "invalid_meal";
    return null;
  }

  for (const reply of draft.responses) {
    const guest = existing.get(reply.guest_id);
    if (!guest) return "unknown_guest";
    const error = check(guest.id, guest.age_type, reply);
    if (error) return error;
  }
  for (const guest of draft.new_plus_ones ?? []) {
    if (!guest.first_name.trim() || !guest.last_name.trim()) return "empty_name";
    if (added.has(guest.client_id)) return "duplicate_guest";
    added.add(guest.client_id);
    // A retry may arrive after the transaction committed but before its response arrived.
    const saved = roster.guests.find((g) => g.rsvp_client_id === guest.client_id);
    const person = saved?.id ?? `new:${guest.client_id}`;
    for (const reply of guest.responses) {
      const error = check(person, "adult", reply);
      if (error) return error;
    }
    if (seen.get(person)?.size !== events.size) return "incomplete_events";
  }
  return roster.guests.some((g) => seen.get(g.id)?.size !== events.size) ? "incomplete_events" : null;
}
