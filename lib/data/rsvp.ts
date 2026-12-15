import { z } from "zod";
import type { WeddingScope } from "./scope";
import type { SubmitRsvpPayload, EventRow, MealOptionRow, QuestionRow, HouseholdRow } from "@/lib/types";
import { checkReplies, type RsvpGuest, type RsvpReply } from "@/lib/domain/rsvp-flow";
import { invalidateCache } from "@/lib/limiter";

export class RsvpValidationError extends Error {
  constructor(public code: string) {
    super(`rsvp validation failed: ${code}`);
  }
}

type Invitation = Pick<HouseholdRow, "id" | "display_name" | "max_party_size" | "plus_one_slots" | "preferred_locale"> & {
  rsvp_revision: string;
  guests: Array<RsvpGuest & { rsvp_client_id: string | null; guest_event_responses: RsvpReply[] }>;
  household_event_invites: { events: EventRow }[];
  weddings: {
    rsvp_deadline: string | null;
    timezone: string;
    meal_options: MealOptionRow[];
    rsvp_questions: (QuestionRow & { event_id: string | null })[];
  };
};

/** One snapshot for the roster, invitations, menu and replies. No wedding-wide response scan. */
export async function getRsvpContext({ db, weddingId }: WeddingScope, token: string) {
  const { data, error } = await db.from("households")
    .select(`
      id, display_name, max_party_size, plus_one_slots, preferred_locale, rsvp_revision,
      guests(id, first_name, last_name, origin, age_type, dietary_restrictions, rsvp_client_id,
        guest_event_responses(guest_id, event_id, attending, meal_option_id)),
      household_event_invites(events!inner(id, name, starts_at, venue_name, rsvp_enabled, seating_published_at, sort_order)),
      weddings!inner(timezone, rsvp_deadline,
        meal_options(id, name, is_kids_meal, sort_order, event_id, is_active, name_i18n),
        rsvp_questions(id, event_id, label, type, options, scope, sort_order, is_active))
    `)
    .eq("wedding_id", weddingId)
    .eq("access_token", token)
    .is("archived_at", null)
    .eq("guests.wedding_id", weddingId)
    .eq("guests.guest_event_responses.wedding_id", weddingId)
    .eq("household_event_invites.wedding_id", weddingId)
    .eq("household_event_invites.events.wedding_id", weddingId)
    .eq("household_event_invites.events.rsvp_enabled", true)
    .eq("weddings.rsvp_questions.is_active", true)
    .eq("weddings.rsvp_questions.scope", "household")
    .order("created_at", { referencedTable: "guests" })
    .maybeSingle();
  if (error) throw new Error("Could not load the invitation.");
  if (!data) return null;
  const { guests: rows, household_event_invites, weddings, ...household } = data as unknown as Invitation;
  const ordered = (a: { sort_order: number }, b: { sort_order: number }) => a.sort_order - b.sort_order;
  const events = household_event_invites.map((i) => i.events).sort(ordered);
  const eventIds = new Set(events.map((e) => e.id));
  const responses = rows.flatMap((g) => g.guest_event_responses).filter((r) => eventIds.has(r.event_id));
  const chosen = new Set(responses.map((r) => r.meal_option_id));
  return {
    household,
    guests: rows.map(({ guest_event_responses, ...guest }) => guest),
    events,
    responses,
    meals: weddings.meal_options.filter((m) => m.is_active || chosen.has(m.id)).sort(ordered),
    questions: weddings.rsvp_questions.filter((q) => !q.event_id || eventIds.has(q.event_id)).sort(ordered),
    timeZone: weddings.timezone,
    deadline: weddings.rsvp_deadline,
    deadlinePassed: !!weddings.rsvp_deadline && Date.parse(weddings.rsvp_deadline) <= Date.now(),
  };
}

// Only the guest editor's fields may reach the service-role RPC.
const id = z.guid().toLowerCase();
const reply = z.strictObject({
  event_id: id,
  attending: z.enum(["yes", "no"]),
  meal_option_id: id.nullable().optional(),
});
export const guestPayloadSchema = z.strictObject({
  complete: z.literal(true),
  responses: z.array(reply.extend({ guest_id: id })).min(1),
  new_plus_ones: z.array(z.strictObject({
    client_id: id,
    first_name: z.string().trim().min(1),
    last_name: z.string().trim().min(1),
    responses: z.array(reply).min(1),
  })).optional(),
  guest_fields: z.array(z.strictObject({ guest_id: id, dietary_restrictions: z.string() })).optional(),
  answers: z.array(z.strictObject({ question_id: id, value: z.union([z.string(), z.boolean()]) })).optional(),
});

export async function submitGuest(scope: WeddingScope, token: string, input: unknown, revision: string) {
  const parsed = guestPayloadSchema.safeParse(input);
  if (!parsed.success) throw new RsvpValidationError("incomplete_rsvp");
  const context = await getRsvpContext(scope, token);
  if (!context) throw new RsvpValidationError("not_found");
  if (context.deadlinePassed) throw new RsvpValidationError("deadline_passed");
  const problem = checkReplies(context, parsed.data);
  if (problem) {
    throw new RsvpValidationError(context.household.rsvp_revision !== revision ? "rsvp_changed" : problem);
  }
  const { data, error } = await scope.db.rpc("submit_guest_rsvp", {
    p_wedding_id: scope.weddingId,
    p_household_id: context.household.id,
    p_expected_revision: revision,
    p_payload: parsed.data,
  });
  const result = verifyCommit(scope, parsed.data.complete, data, error);
  return { ...result, household: context.household, questions: context.questions };
}

/** Admin edits apply to a single reply. The guest form always sends a full roster. */
export async function submitAdminResponse(
  scope: WeddingScope,
  householdId: string,
  response: SubmitRsvpPayload["responses"][number],
  revision: string, actorId: string,
) {
  const result = await scope.db.rpc("submit_admin_reply", {
    p_wedding: scope.weddingId, p_household: householdId,
    p_revision: revision, p_response: response, p_actor: actorId,
  });
  verifyCommit(scope, false, result.data, result.error);
}

function verifyCommit(
  scope: WeddingScope, complete: boolean,
  data: { status: string; revision: string; replayed: boolean } | null,
  error: { message: string } | null,
) {
  if (error) {
    const knownRpcErrors = new Set([
      "not_found",
      "deadline_passed",
      "empty_name",
      "no_plus_one_slot",
      "over_party_size",
      "unknown_guest",
      "invalid_meal",
      "incomplete_rsvp",
      "rsvp_changed",
    ]);
    if (knownRpcErrors.has(error.message)) throw new RsvpValidationError(error.message);
    throw new Error(error.message);
  }

  if (!data || (complete && !["completed", "declined"].includes(data.status))) {
    throw new RsvpValidationError("incomplete_rsvp");
  }
  invalidateCache(`metrics:${scope.weddingId}`);
  return data;
}

/**
 * "Will you need hotel recommendations?" has no stable key — the question bank
 * is free-form and the couple can reword it in the admin — so the English label
 * containing "hotel" is the signal. Type must be boolean: a text answer that
 * merely mentions a hotel is not a request for recommendations.
 */
export function isHotelQuestion(q: { type: string; label: Record<string, string> | null }): boolean {
  return q.type === "boolean" && /hotel/i.test(q.label?.en ?? "");
}

export function hotelRecsRequested(
  questions: Array<{ id: string; type: string; label: Record<string, string> | null }>,
  answers: Array<{ question_id: string; value: unknown }>,
): boolean {
  const ids = new Set(questions.filter(isHotelQuestion).map((q) => q.id));
  return answers.some((a) => ids.has(a.question_id) && (a.value === true || a.value === "true"));
}

/** Whether this household answered yes to the hotel-recommendations question. */
export async function wantsHotelRecs(scope: WeddingScope, householdId: string, questions: QuestionRow[]): Promise<boolean> {
  const hotelIds = questions.filter(isHotelQuestion).map((q) => q.id);
  if (!hotelIds.length) return false;
  const { data: answers } = await scope.db.from("rsvp_answers")
    .select("question_id, value")
    .eq("wedding_id", scope.weddingId)
    .eq("household_id", householdId)
    .in("question_id", hotelIds);
  return hotelRecsRequested(questions, answers ?? []);
}
