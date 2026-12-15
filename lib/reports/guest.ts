import * as facts from "@/lib/data/guest-facts";
import { liveResponses } from "@/lib/data/event-rules";
import { list } from "@/lib/data/households";
import { guestStanding, mealCounts } from "@/lib/data/metrics";
import { readAll } from "@/lib/data/query";
import type { WeddingScope } from "@/lib/data/scope";
import type { ResponseRow } from "@/lib/types";

export const reports = [
  "addresses", "households", "guest-list", "rsvp-status", "attending", "declined",
  "pending", "meals", "dietary", "accessibility", "seating", "caterer",
] as const;
export type GuestReport = typeof reports[number];
export type Table = { name: string; rows: Array<Record<string, string | number>> };

/** A reply, seat and meal all refer to the same guest and event. */
export async function reportData(scope: WeddingScope, report: GuestReport) {
  const needSeats = ["guest-list", "seating", "caterer", "dietary"].includes(report);
  const needMeals = ["guest-list", "seating", "caterer", "meals", "attending"].includes(report);
  const [hhs, replies, invites, events, meals, seats, tables] = await Promise.all([
    list(scope), facts.replies(scope), facts.invites(scope), facts.events(scope),
    needMeals ? facts.meals(scope) : [], needSeats ? facts.seats(scope) : [], needSeats ? facts.tables(scope) : [],
  ]);
  const rows = hhs.flatMap(h => h.guests.map(g => ({ h, g })));
  const responses = liveResponses(replies, invites, rows.map(r => r.g));
  const answered = new Set(responses.filter(r => r.attending !== "pending").map(r => r.guest_id));
  const invited = new Set(invites.map(i => `${i.household_id}:${i.event_id}`));
  const reply = new Map(responses.map(r => [facts.guestEventKey(r), r]));
  const byTable = new Map(tables.map(t => [t.id, t]));
  const byMeal = new Map(meals.map(m => [m.id, m]));
  const bySeat = new Map(seats.map(s => [facts.guestEventKey(s), s]));
  const byEvent = new Map(events.map(e => [e.id, e]));
  const guests = new Map(rows.map(row => [row.g.id, row]));
  const attending = responses.filter(r => r.attending === "yes");
  const accepted = new Map<string, ResponseRow[]>();
  for (const r of attending) {
    const group = accepted.get(r.guest_id);
    if (group) group.push(r);
    else accepted.set(r.guest_id, [r]);
  }
  const meal = (r: ResponseRow) => {
    const m = byMeal.get(r.meal_option_id ?? "");
    return m && (!m.event_id || m.event_id === r.event_id) ? m.name : "";
  };
  const seat = (r: ResponseRow) => {
    const s = bySeat.get(facts.guestEventKey(r));
    const t = s && byTable.get(s.table_id);
    return t?.event_id === r.event_id && s ? { ...s, name: t.name } : null;
  };
  const eventName = (id: string) => byEvent.get(id)?.name ?? id;
  // Keep single-valued cells simple. Label each event when the values differ.
  const choices = (id: string, value: (r: ResponseRow) => string) => {
    const rs = accepted.get(id) ?? [];
    const values = rs.map(value);
    if (new Set(values).size <= 1) return values[0] ?? "";
    return rs.map((r, i) => `${eventName(r.event_id)}: ${values[i] || "—"}`).join(" / ");
  };
  const seated = attending.flatMap(r => {
    const s = seat(r);
    return s ? [{ ...guests.get(r.guest_id)!, seat: s, meal: meal(r), event: eventName(r.event_id) }] : [];
  });
  return { hhs, rows, guests, responses, answered, invited, reply, events, meals,
    attending, meal, seat, choices, eventName, seated };
}

export async function buildReport(scope: WeddingScope, report: GuestReport): Promise<Table> {
  if (report === "addresses") {
    const hhs = await readAll(() => scope.db.from("households")
      .select("display_name,primary_contact_name,mailing_address,email,phone")
      .eq("wedding_id", scope.weddingId).is("archived_at", null).order("display_name").order("id"));
    return { name: "Addresses", rows: hhs.map(h => {
      const a = h.mailing_address;
      return {
        Household: h.display_name, Contact: h.primary_contact_name ?? "",
        Address: a?.raw || [a?.street, a?.city, a?.state, a?.zip, a?.country].filter(Boolean).join(", "),
        Email: h.email ?? "", Phone: h.phone ?? "",
      };
    }) };
  }
  if (report === "households") {
    return { name: "Households", rows: (await list(scope)).map(h => ({
      Household: h.display_name, Contact: h.primary_contact_name ?? "", Email: h.email ?? "",
      Phone: h.phone ?? "", Guests: h.guests.length, "Max Party": h.max_party_size,
      "Plus Ones": h.plus_one_slots, Status: h.rsvp_status, "Invite Code": h.invite_code,
      Language: h.preferred_locale,
    })) };
  }
  if (report === "accessibility") {
    return { name: "Accessibility", rows: (await list(scope)).flatMap(h =>
      h.guests.filter(g => g.accessibility_needs).map(g => ({
        Guest: `${g.first_name} ${g.last_name}`, Household: h.display_name, Needs: g.accessibility_needs!,
      }))) };
  }
  const { hhs, rows, guests, responses, answered, invited, reply, events, meals,
    attending, meal, seat, choices, eventName, seated } = await reportData(scope, report);
  const table = (r: ResponseRow) => seat(r)?.name ?? "";
  switch (report) {
    case "guest-list": {
      // Duplicate event names must not overwrite each other or a fixed column.
      const used = new Set(["Household", "First Name", "Last Name", "Age Type", "Origin",
        "Meal", "Dietary", "Allergies", "Accessibility", "Table", "VIP", "__proto__"]);
      const columns = events.map(e => {
        let label = e.name;
        for (let i = 2; used.has(label); i++) label = `${e.name} (${i})`;
        used.add(label);
        return { label, id: e.id };
      });
      return { name: "Guest List", rows: rows.map(({ h, g }) => ({
        Household: h.display_name, "First Name": g.first_name, "Last Name": g.last_name,
        "Age Type": g.age_type, Origin: g.origin,
        ...Object.fromEntries(columns.map(({ label, id }) => [label, invited.has(`${h.id}:${id}`)
          ? reply.get(`${g.id}:${id}`)?.attending ?? "pending" : "not invited"])),
        Meal: choices(g.id, meal), Dietary: g.dietary_restrictions ?? "", Allergies: g.allergies ?? "",
        Accessibility: g.accessibility_needs ?? "", Table: choices(g.id, table), VIP: g.is_vip ? "yes" : "",
      })) };
    }
    case "rsvp-status":
      return { name: "RSVP Status", rows: hhs.map(h => ({
        Household: h.display_name, Status: h.rsvp_status,
        Responded: h.guests.filter(g => answered.has(g.id)).length, Total: h.guests.length,
      })) };
    case "attending":
    case "declined":
    case "pending": {
      const status = guestStanding(responses);
      const waiting = new Set(hhs.filter(h => events.some(e => e.rsvp_enabled && invited.has(`${h.id}:${e.id}`))).map(h => h.id));
      return { name: report, rows: rows.filter(({ h, g }) => report === "pending"
        ? waiting.has(h.id) && !status.attending.has(g.id) && !status.declined.has(g.id)
        : status[report].has(g.id)).map(({ h, g }) => ({
          Household: h.display_name, Guest: `${g.first_name} ${g.last_name}`,
          ...(report === "attending" ? { Meal: choices(g.id, meal) } : {}), Email: h.email ?? "",
        })) };
    }
    case "meals":
      return { name: "Meal Counts", rows: mealCounts(responses, meals).map(m => ({ Meal: m.name, Count: m.count })) };
    case "dietary":
      return { name: "Dietary", rows: rows.filter(({ g }) => g.dietary_restrictions || g.allergies).map(({ h, g }) => ({
        Guest: `${g.first_name} ${g.last_name}`, Household: h.display_name, Dietary: g.dietary_restrictions ?? "",
        Allergies: g.allergies ?? "", Table: choices(g.id, table),
      })) };
    case "seating":
      return { name: "Seating", rows: seated.map(({ h, g, seat, event, meal }) => ({
        Event: event, Table: seat.name, Guest: `${g.first_name} ${g.last_name}`, Household: h.display_name, Meal: meal,
      })) };
    case "caterer":
      return { name: "Caterer", rows: attending.map(r => {
        const { h, g } = guests.get(r.guest_id)!;
        return {
          Guest: `${g.first_name} ${g.last_name}`, Table: table(r), Meal: meal(r) || "MISSING",
          "Kids Meal": g.age_type !== "adult" ? "yes" : "",
          Dietary: [g.dietary_restrictions, g.allergies].filter(Boolean).join(" / "),
          Household: h.display_name, Event: eventName(r.event_id),
        };
      }) };
  }
}
