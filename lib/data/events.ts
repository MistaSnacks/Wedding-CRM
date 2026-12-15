import type { WeddingScope } from "./scope";
import {
  validateEvent,
  type DeletionImpact,
  type EventFieldError,
} from "./event-rules";
import * as activity from "./activity";
import { readAll } from "./query";
import { invalidateCache } from "@/lib/limiter";

/**
 * I/O for event management. All logic worth testing lives in `event-rules.ts`
 * (vitest only covers `lib/**`), so this module stays a thin, auditable shell:
 * every function takes a `WeddingScope` and filters on `wedding_id`. That is
 * the tenancy guarantee; RLS is the backstop.
 */

export type EventVisibility = "all" | "invited_only";

/**
 * The full `events` row. Deliberately separate from `lib/types.ts`'s
 * `EventRow`, which is a narrower projection several existing pages select
 * into — widening that type would break them, and this task does not refactor
 * their queries.
 */
export type EventDetailRow = {
  id: string;
  wedding_id: string;
  name: string;
  starts_at: string | null;
  ends_at: string | null;
  venue_name: string | null;
  venue_address: string | null;
  dress_code: string | null;
  visibility: EventVisibility;
  rsvp_enabled: boolean;
  seating_published_at: string | null;
  sort_order: number;
  edit_revision: number;
};

export type EventInput = {
  name: string;
  startsAt?: string | null;
  endsAt?: string | null;
  venueName?: string | null;
  venueAddress?: string | null;
  dressCode?: string | null;
  rsvpEnabled?: boolean;
};

/** Thrown when `validateEvent` rejects a draft, carrying per-field messages. */
export class EventValidationError extends Error {
  constructor(public errors: EventFieldError[]) {
    super(errors.map((e) => e.message).join(" "));
    this.name = "EventValidationError";
  }
}

const EVENT_COLS =
  "id, wedding_id, name, starts_at, ends_at, venue_name, venue_address, dress_code, visibility, rsvp_enabled, seating_published_at, sort_order, edit_revision";

/** Blank strings from a form mean "not set", not an empty value. */
function orNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function list(scope: WeddingScope): Promise<EventDetailRow[]> {
  return readAll<EventDetailRow>(() => scope.db.from("events").select(EVENT_COLS)
    .eq("wedding_id", scope.weddingId).order("sort_order").order("id"));
}

/** Validated, wedding-scoped patch shared by create and update. */
function toRow(input: EventInput): {
  name: string;
  starts_at: string | null;
  ends_at: string | null;
  venue_name: string | null;
  venue_address: string | null;
  dress_code: string | null;
  rsvp_enabled: boolean;
} {
  const validation = validateEvent({
    name: input.name,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
  });
  if (!validation.ok) throw new EventValidationError(validation.errors);

  return {
    name: validation.value.name,
    starts_at: validation.value.startsAt,
    ends_at: validation.value.endsAt,
    venue_name: orNull(input.venueName),
    venue_address: orNull(input.venueAddress),
    dress_code: orNull(input.dressCode),
    rsvp_enabled: input.rsvpEnabled ?? true,
  };
}

/** Scope-only clicks never send a form snapshot. Full edits carry the
 * revision that the editor opened. PostgreSQL also grants the invitations. */
export async function save(
  scope: WeddingScope,
  id: string | null,
  visibility: EventVisibility,
  edit: { fields: EventInput; revision: number | null } | null,
  actorId: string,
): Promise<{ id: string; openInvites: boolean }> {
  const { data, error } = await scope.db.rpc("save_event", {
    p_wedding_id: scope.weddingId,
    p_event_id: id,
    p_visibility: visibility,
    p_fields: edit ? toRow(edit.fields) : null,
    p_revision: edit?.revision ?? null,
    p_actor_id: actorId,
  });
  if (error) throw new Error(error.message);
  invalidateCache(`metrics:${scope.weddingId}`);
  return data;
}

export async function remove(scope: WeddingScope, id: string, typedName: string, actorId: string, review: DeletionImpact) {
  const { error } = await scope.db.rpc("delete_event", {
    p_wedding_id: scope.weddingId, p_event_id: id, p_name: typedName.trim(), p_actor_id: actorId, p_review: review,
  });
  if (error) throw new Error(error.message);
  invalidateCache(`metrics:${scope.weddingId}`);
}

/**
 * Writes `sort_order` to match the given order. Ids outside this wedding match
 * nothing, so a foreign id is a silent no-op rather than a cross-tenant write.
 */
export async function reorder(
  scope: WeddingScope,
  orderedIds: string[],
  actorId?: string,
): Promise<void> {
  // One RPC, one statement (0009): the order applies entirely or not at all.
  // Per-row updates left a half-applied mixture when one failed midway, which
  // the client's optimistic rollback then misreported as unchanged.
  const { error } = await scope.db.rpc("reorder_events", {
    p_wedding_id: scope.weddingId,
    p_ordered_ids: orderedIds,
  });
  if (error) throw new Error(error.message);

  await activity.log(scope, {
    actorType: "admin",
    actorId,
    action: "event.reordered",
    payload: { order: orderedIds },
  });
}

export type InviteDelta = { add: string[]; remove: string[] };

/** A delta preserves unrelated changes by other editors. The database locks
 * the event and applies invites, response placeholders and the log together. */
export async function applyInviteDelta(
  scope: WeddingScope,
  eventId: string,
  delta: InviteDelta,
  actorId?: string,
): Promise<{ added: number; removed: number }> {
  if (!delta.add.length && !delta.remove.length) return { added: 0, removed: 0 };
  const { data, error } = await scope.db.rpc("apply_event_invite_delta", {
    p_wedding_id: scope.weddingId,
    p_event_id: eventId,
    p_add: delta.add,
    p_remove: delta.remove,
    p_actor_id: actorId ?? null,
  });
  if (error) throw new Error(error.message);
  invalidateCache(`metrics:${scope.weddingId}`);
  return data;
}

/** Include uninvited replies, since deletion removes those as well. */
export async function impactOf(scope: WeddingScope, eventId: string): Promise<DeletionImpact> {
  const { data, error } = await scope.db.rpc("event_deletion_impact", {
    p_wedding_id: scope.weddingId, p_event_id: eventId,
  });
  if (error || !data) throw new Error("Could not verify what this event would remove.");
  return data;
}
