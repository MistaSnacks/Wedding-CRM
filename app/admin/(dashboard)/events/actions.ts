"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { requireEditor } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import * as events from "@/lib/data/events";
import { EventValidationError } from "@/lib/data/events";
import type { DeletionImpact } from "@/lib/data/event-rules";
import { toInstant } from "@/components/admin/events/when";

/**
 * Server actions for event management.
 *
 * Every one of these is a write gate, so every one calls `requireEditor()` —
 * pages use `requireEditorPage()` instead, which redirects. `requireEditor`
 * throws, and there is no error boundary on this surface, so each action
 * catches and returns a sentence the screen can render rather than letting a
 * rejected promise take the page down.
 *
 * That catch-all is a trap, so every one of them opens with
 * `unstable_rethrow`. `requireEditor` → `requireAdmin` calls `redirect()` when
 * the session has lapsed, and Next implements `redirect()` (and `notFound()`)
 * by *throwing* a control-flow signal rather than an error. Swallowed, it never
 * navigates and `readableError` renders its internal message — the literal
 * string `NEXT_REDIRECT` — into the pink box on screen. Rethrown, the framework
 * completes the navigation and she lands on the sign-in page, which is what an
 * expired session is supposed to do.
 */

export type EventFormState = {
  ok: boolean;
  /** Keyed by the question it belongs under, so it renders where it matters. */
  fieldErrors?: { name?: string; when?: string; form?: string };
  savedEventId?: string;
  /** True when the next useful step is choosing who's coming. */
  openInvites?: boolean;
};

export type ActionResult = { ok: boolean; message?: string };

/** Turns anything thrown into one sentence, in her words where we have them. */
function readableError(error: unknown): string {
  if (error instanceof EventValidationError) return error.errors.map((e) => e.message).join(" ");
  if (error instanceof Error) return error.message;
  return "Something went wrong. Nothing was changed.";
}

export async function setEventScope(eventId: string, everyone: boolean): Promise<ActionResult> {
  try {
    const admin = await requireEditor();
    const scope = forWedding(admin.weddingId);
    await events.save(scope, eventId, everyone ? "all" : "invited_only", null, admin.userId);
    revalidatePath("/admin/events");
    revalidatePath("/admin/guests");
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, message: readableError(error) };
  }
}

/** Full edits carry the revision that the editor opened. */
export async function saveEvent(
  eventId: string | null,
  _prev: EventFormState,
  formData: FormData,
): Promise<EventFormState> {
  try {
    const admin = await requireEditor();
    const scope = forWedding(admin.weddingId);

    const { data: wedding, error } = await scope.db
      .from("weddings")
      .select("timezone")
      .eq("id", scope.weddingId)
      .single();
    if (error) throw new Error("Could not load the event time zone.");
    const timeZone: string = wedding?.timezone ?? "America/Los_Angeles";

    const name = String(formData.get("name") ?? "").trim();
    const date = String(formData.get("date") ?? "").trim();
    const time = String(formData.get("time") ?? "").trim();
    const everyone = String(formData.get("everyone") ?? "yes") === "yes";
    const rsvpEnabled = String(formData.get("rsvp") ?? "yes") === "yes";

    if (name.length === 0) {
      return { ok: false, fieldErrors: { name: "This needs a name before it can be saved." } };
    }
    if (date.length === 0 && time.length > 0) {
      return {
        ok: false,
        fieldErrors: { when: "Pick a day too — a time on its own has nothing to attach to." },
      };
    }

    const startsAt = toInstant(date, time, timeZone);
    if (date && !startsAt) {
      return { ok: false, fieldErrors: { when: "Check the event date and time." } };
    }

    // `ends_at` has no input — it rides along hidden so an edit can't blank it.
    // Nothing in this admin can set or show it, so if she moves the start past
    // a stale end there is no field she could fix, and the save would dead-end
    // on "this event ends before it starts". The end is dropped instead: she
    // has just said when it starts, and an end before that is no longer true.
    const carriedEndsAt = String(formData.get("endsAt") ?? "") || null;
    const endsAt =
      carriedEndsAt !== null &&
      startsAt !== null &&
      Date.parse(carriedEndsAt) < Date.parse(startsAt)
        ? null
        : carriedEndsAt;

    const input = {
      name,
      startsAt,
      endsAt,
      venueName: String(formData.get("venueName") ?? ""),
      venueAddress: String(formData.get("venueAddress") ?? ""),
      dressCode: String(formData.get("dressCode") ?? ""),
      rsvpEnabled,
    };

    const revision = formData.get("revision");
    const saved = await events.save(scope, eventId, everyone ? "all" : "invited_only", {
      fields: input,
      revision: revision === null ? null : Number(revision),
    }, admin.userId);

    revalidatePath("/admin/events");
    revalidatePath("/admin/guests");
    return {
      ok: true,
      savedEventId: saved.id,
      openInvites: saved.openInvites,
    };
  } catch (error) {
    unstable_rethrow(error);
    const message = readableError(error);
    if (error instanceof EventValidationError) {
      const field = error.errors[0]?.field;
      return { ok: false, fieldErrors: field === "name" ? { name: message } : { when: message } };
    }
    return { ok: false, fieldErrors: { form: message } };
  }
}

/**
 * What deleting would destroy, read at the moment she asks rather than when
 * the page loaded — the number on the confirmation has to be the number of
 * rows the delete actually removes.
 */
export async function deletionCost(
  eventId: string,
): Promise<{ ok: boolean; message?: string; impact?: DeletionImpact }> {
  try {
    const admin = await requireEditor();
    const scope = forWedding(admin.weddingId);
    return { ok: true, impact: await events.impactOf(scope, eventId) };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, message: readableError(error) };
  }
}

/**
 * The most dangerous action here. The typed-name check is re-run on the server
 * against a freshly read impact, so a reply that arrived after the page
 * rendered still forces the guard instead of slipping through a confirmation
 * that was armed while the event looked empty.
 */
export async function deleteEvent(eventId: string, typedName: string, review: DeletionImpact): Promise<ActionResult> {
  try {
    const admin = await requireEditor();
    const scope = forWedding(admin.weddingId);

    await events.remove(scope, eventId, typedName, admin.userId, review);
    revalidatePath("/admin/events");
    revalidatePath("/admin/guests");
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, message: readableError(error) };
  }
}

export async function reorderEvents(orderedIds: string[]): Promise<ActionResult> {
  try {
    const admin = await requireEditor();
    const scope = forWedding(admin.weddingId);
    await events.reorder(scope, orderedIds, admin.userId);
    revalidatePath("/admin/events");
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, message: readableError(error) };
  }
}

/**
 * The matrix, from the event's side. Takes the *change* the user made, not the
 * whole selection: a full list is a snapshot of the page at render time, and
 * committing a stale snapshot un-invites everyone added since it rendered —
 * an import finishing in another tab, or a second editor. A delta only ever
 * touches the boxes she actually ticked.
 */
export async function setEventInvites(
  eventId: string,
  delta: { add: string[]; remove: string[] },
): Promise<ActionResult> {
  try {
    const admin = await requireEditor();
    const scope = forWedding(admin.weddingId);
    await events.applyInviteDelta(scope, eventId, delta, admin.userId);
    revalidatePath("/admin/events");
    revalidatePath("/admin/guests");
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, message: readableError(error) };
  }
}

/**
 * The same matrix from the household's side: one household, one event, one
 * direction. Written as a delta directly — the old read-modify-write of the
 * event's whole list could replay a stale list and clobber a concurrent edit.
 */
export async function setHouseholdInvite(
  householdId: string,
  eventId: string,
  invited: boolean,
): Promise<ActionResult> {
  try {
    const admin = await requireEditor();
    const scope = forWedding(admin.weddingId);

    await events.applyInviteDelta(
      scope,
      eventId,
      invited ? { add: [householdId], remove: [] } : { add: [], remove: [householdId] },
      admin.userId,
    );
    revalidatePath("/admin/events");
    revalidatePath(`/admin/guests/${householdId}`);
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, message: readableError(error) };
  }
}
