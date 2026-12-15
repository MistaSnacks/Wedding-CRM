import fc from "fast-check";
import { expect, it } from "vitest";
import { guestPayloadSchema } from "@/lib/data/rsvp";
import { availableMeals, checkReplies, type RsvpGuest, type RsvpReply } from "./rsvp-flow";

const guest = (id: string): RsvpGuest => ({
  id, first_name: "Guest", last_name: "Test", age_type: "adult", origin: "named", dietary_restrictions: null,
});
const menu = {
  id: "meal", event_id: "e0", name: "Test meal", is_active: true, is_kids_meal: false, name_i18n: {}, sort_order: 1,
};
const dimensions = fc.tuple(fc.nat(7), fc.nat(5), fc.nat());

it("requires a nonempty guest × event matrix with exactly one Yes/No reply per pair", () => {
  fc.assert(fc.property(dimensions, fc.boolean(), ([g, e, n], complete) => {
    const guests = Array.from({ length: g }, (_, i) => guest(`g${i}`));
    const events = Array.from({ length: e }, (_, i) => ({ id: `e${i}` }));
    const roster = { guests, events, meals: [], responses: [] };
    const full: RsvpReply[] = guests.flatMap((person, index) => events.map((event, j) => ({
      guest_id: person.id, event_id: event.id, attending: (index + j + n) % 2 ? "yes" : "no", meal_option_id: null,
    })));
    const check = (responses: RsvpReply[]) => checkReplies(roster, { responses, complete });
    if (!g || !e) {
      expect(check(full)).toBe("invitation_unavailable");
      return;
    }
    expect(check(full)).toBeNull();
    const i = n % full.length;
    expect(check(full.filter((_, k) => k !== i))).toBe("incomplete_events");
    expect(check([...full, full[i]])).toBe("duplicate_guest");
    expect(check(full.map((r, k) => k === i ? { ...r, attending: "pending" } : r))).toBe("incomplete_events");
    expect(check(full.map((r, k) => k === i ? { ...r, event_id: "uninvited" } : r))).toBe("incomplete_events");
  }));
});

it("only requires an eligible meal on a Yes and preserves a retired choice only for its original reply", () => {
  fc.assert(fc.property(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), (kids, adult, correctEvent, offered) => {
    const meal = { ...menu, is_kids_meal: kids, is_active: offered };
    const person = { ...guest("person"), age_type: adult ? "adult" as const : "child" as const };
    const id = correctEvent ? menu.event_id : "another";
    const roster = { guests: [person], events: [{ id }], meals: [meal], responses: [] };
    const reply = { guest_id: person.id, event_id: id, attending: "yes" as const, meal_option_id: meal.id };
    const expected = correctEvent && offered && (!kids || !adult);
    expect(availableMeals([meal], id, person.age_type).length).toBe(Number(expected));
    expect(checkReplies(roster, { complete: true, responses: [reply] })).toBe(expected ? null : "invalid_meal");
    expect(checkReplies(roster, { complete: true, responses: [{ ...reply, meal_option_id: null }] }))
      .toBe(expected ? "incomplete_meals" : null);
    expect(checkReplies(roster, { complete: true, responses: [{ ...reply, attending: "no", meal_option_id: null }] })).toBeNull();
    if (correctEvent && (!kids || !adult)) {
      expect(checkReplies({ ...roster, responses: [reply] }, { complete: true, responses: [reply] })).toBeNull();
    }
  }));
});

it("tracks plus-one retries by client id, including guests who share a name", () => {
  fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 1, maxLength: 5 }), fc.boolean(), (ids, yes) => {
    const replies = [{ event_id: "event", attending: yes ? "yes" as const : "no" as const }];
    const plus = ids.map((client_id) => ({ client_id, first_name: "A", last_name: "Test", responses: replies }));
    const draft = { complete: true, responses: [{ ...replies[0], guest_id: "main" }], new_plus_ones: plus };
    const roster = { guests: [guest("main")], events: [{ id: "event" }], meals: [], responses: [] };
    const saved = ids.map((id, i) => ({ ...guest(`added-${i}`), origin: "plus_one" as const, rsvp_client_id: id }));
    expect(checkReplies(roster, draft)).toBeNull();
    expect(checkReplies({ ...roster, guests: [...roster.guests, ...saved] }, draft)).toBeNull();
    expect(checkReplies(roster, { ...draft, new_plus_ones: [...plus, plus[0]] })).toBe("duplicate_guest");
    expect(checkReplies(roster, { ...draft, new_plus_ones: [{ ...plus[0], first_name: " " }] })).toBe("empty_name");
    expect(checkReplies(roster, { ...draft, new_plus_ones: [{ ...plus[0], responses: [] }] })).toBe("incomplete_events");
  }));
});

it("rejects draft writes, empty saves and caller-provided administrative RPC fields", () => {
  fc.assert(fc.property(fc.uuid(), fc.uuid(), fc.boolean(), (guest_id, event_id, complete) => {
    const draft = { complete, responses: [{ guest_id, event_id, attending: "no" }] };
    expect(guestPayloadSchema.safeParse(draft).success).toBe(complete);
    expect(guestPayloadSchema.safeParse({ complete, responses: [] }).success).toBe(false);
    for (const key of ["via", "actor_id", "remove_plus_one_ids", "confirmation"]) {
      expect(guestPayloadSchema.safeParse({ ...draft, [key]: guest_id }).success).toBe(false);
    }
  }));
});
