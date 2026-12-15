/**
 * Pure rules for event management. No I/O, no React, no `Date.now()` — vitest
 * only covers `lib/**`, so everything worth testing lives here and
 * `lib/data/events.ts` stays a thin shell around Supabase.
 */

/** One `household_event_invites` row, as read. */
export type EventInviteFact = { event_id: string; household_id: string };

/** One row per invited or responding household, one meal per guest. */
export type DeletionImpact = {
  households: number;
  replied: number;
  mealsChosen: number;
  responseRows: number;
  dishes: number;
  tables: number;
  seats: number;
  questions: number;
  answers: number;
  budgetLinks: number;
  requiresConfirmation: boolean;
};

export type InviteDiff = { toAdd: string[]; toRemove: string[] };

export type EventFieldError = { field: "name" | "startsAt" | "endsAt"; message: string };

export type EventDraft = {
  name: string;
  startsAt?: string | null;
  endsAt?: string | null;
};

export type EventValidation =
  | { ok: true; value: { name: string; startsAt: string | null; endsAt: string | null } }
  | { ok: false; errors: EventFieldError[] };

/**
 * What to write so the invite list for an event matches `selected`.
 *
 * Set-based and order-independent: re-saving an unchanged selection returns two
 * empty arrays, so the caller writes nothing. That keeps a no-op save from
 * churning rows (and from firing cascade side effects on responses).
 */
export function inviteDiff(current: string[], selected: string[]): InviteDiff {
  const currentSet = new Set(current);
  const selectedSet = new Set(selected);
  return {
    toAdd: [...selectedSet].filter((id) => !currentSet.has(id)),
    toRemove: [...currentSet].filter((id) => !selectedSet.has(id)),
  };
}

/**
 * The subset of response rows that are backed by a live invite.
 *
 * Un-inviting a household keeps its `guest_event_responses` rows on purpose
 * (re-inviting restores the replies), so a response row's existence no longer
 * implies the guest is coming. Anything that *counts* — meals, attendance,
 * exports, seating — must count only responses whose household currently holds
 * an invite for that event. Deletion impact is the deliberate exception: a
 * delete destroys orphaned rows too, so it counts everything.
 *
 * Generic over the row type so `ResponseRow` (with `responded_via` etc.)
 * passes through unchanged. A guest missing from `guests` cannot be traced to
 * a household, so its rows are dropped rather than counted as live.
 */
export function liveResponses<R extends { guest_id: string; event_id: string }>(
  responses: R[],
  invites: EventInviteFact[],
  guests: Array<{ id: string; household_id: string }>,
): R[] {
  const householdOf = new Map(guests.map((g) => [g.id, g.household_id]));
  const invited = new Set(invites.map((i) => `${i.household_id} ${i.event_id}`));
  return responses.filter((r) => {
    const household = householdOf.get(r.guest_id);
    return household !== undefined && invited.has(`${household} ${r.event_id}`);
  });
}

/** Blank, whitespace-only, null and undefined all mean "not set". */
function blankToNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Only the name is required — a half-finished event is normal months out, so
 * date, time and venue are all optional. An end before its start is the one
 * genuine contradiction.
 *
 * Dates are compared as instants via `Date.parse`, not as strings: an ISO
 * string with an offset can sort earlier as text while being later in time.
 * An unparseable date is an error rather than being silently dropped, because
 * a NaN comparison would let a bad range through.
 */
export function validateEvent(draft: EventDraft): EventValidation {
  const errors: EventFieldError[] = [];

  const name = draft.name.trim();
  if (name.length === 0) {
    errors.push({ field: "name", message: "Give this event a name." });
  }

  const startsAt = blankToNull(draft.startsAt);
  const endsAt = blankToNull(draft.endsAt);

  const startMs = startsAt === null ? null : Date.parse(startsAt);
  const endMs = endsAt === null ? null : Date.parse(endsAt);

  if (startMs !== null && Number.isNaN(startMs)) {
    errors.push({ field: "startsAt", message: "That start date is not a real date." });
  }
  if (endMs !== null && Number.isNaN(endMs)) {
    errors.push({ field: "endsAt", message: "That end date is not a real date." });
  }

  if (
    startMs !== null &&
    endMs !== null &&
    !Number.isNaN(startMs) &&
    !Number.isNaN(endMs) &&
    endMs < startMs
  ) {
    errors.push({ field: "endsAt", message: "This event ends before it starts." });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name, startsAt, endsAt } };
}
