import type { EventRow, MealOptionRow, ResponseRow, SeatAssignmentRow, SeatingTableRow } from "@/lib/types";
import type { EventInviteFact } from "./event-rules";
import { readAll } from "./query";
import type { WeddingScope } from "./scope";

/** Keep each page in a unique order. A failed page must fail the whole report. */
export function replies({ db, weddingId }: WeddingScope, eventId?: string) {
  return readAll<ResponseRow>(() => {
    const q = db.from("guest_event_responses")
      .select("guest_id,event_id,attending,meal_option_id,responded_at,responded_via")
      .eq("wedding_id", weddingId).order("guest_id").order("event_id");
    return eventId ? q.eq("event_id", eventId) : q;
  });
}

export function invites({ db, weddingId }: WeddingScope, eventId?: string) {
  return readAll<EventInviteFact>(() => {
    const q = db.from("household_event_invites").select("household_id,event_id")
      .eq("wedding_id", weddingId).order("household_id").order("event_id");
    return eventId ? q.eq("event_id", eventId) : q;
  });
}

export function seats({ db, weddingId }: WeddingScope) {
  return readAll<SeatAssignmentRow>(() => db.from("seat_assignments")
    .select("guest_id,event_id,table_id,seat_number")
    .eq("wedding_id", weddingId).order("guest_id").order("event_id"));
}

export function tables({ db, weddingId }: WeddingScope) {
  return readAll<SeatingTableRow>(() => db.from("seating_tables")
    .select("id,event_id,name,capacity,shape,pos_x,pos_y")
    .eq("wedding_id", weddingId).order("id"));
}

export function meals({ db, weddingId }: WeddingScope) {
  return readAll<MealOptionRow>(() => db.from("meal_options")
    .select("id,name,is_kids_meal,sort_order,event_id,is_active,name_i18n")
    .eq("wedding_id", weddingId).order("sort_order").order("id"));
}

export function events({ db, weddingId }: WeddingScope) {
  return readAll<EventRow>(() => db.from("events")
    .select("id,name,starts_at,venue_name,rsvp_enabled,seating_published_at,sort_order")
    .eq("wedding_id", weddingId).order("sort_order").order("id"));
}

export const guestEventKey = (row: { guest_id: string; event_id: string }) =>
  `${row.guest_id}:${row.event_id}`;
