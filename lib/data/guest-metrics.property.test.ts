import fc from "fast-check";
import { expect, it } from "vitest";
import { documentDownloadName, documentFileError, DOCUMENT_MAX_BYTES } from "@/lib/documents";
import { normalizeInviteCode } from "@/lib/domain/invitation-rules";
import { selectGuestFeed } from "./activity-rules";
import { liveResponses } from "./event-rules";
import { guestStanding, mealCounts } from "./metrics";

it("counts distinct invited guests per dish and ignores replies after an invitation disappears", () => {
  const id = fc.nat(6).map(String);
  const reply = fc.record({ guest_id: id, event_id: id, attending: fc.constantFrom("yes", "no", "pending"),
    meal_option_id: fc.option(fc.constantFrom("a", "b")) });
  const guests = Array.from({ length: 6 }, (_, i) => ({ id: String(i), household_id: String(i % 2) }));
  const meals = [{ id: "a", name: "A", sort_order: 1 }, { id: "b", name: "B", sort_order: 0 }];
  fc.assert(fc.property(fc.array(reply, { maxLength: 50 }), fc.array(id), fc.array(id), (rs, a, b) => {
    const invites = [a, b].flatMap((ids, i) => ids.map((event_id) => ({ household_id: String(i), event_id })));
    const active = liveResponses([...rs, ...rs], invites, guests);
    const byGuest = guests.map((g) => rs.filter((r) =>
      r.guest_id === g.id && (g.household_id === "0" ? a : b).includes(r.event_id)));
    const expected = meals.map((meal) => ({
      name: meal.name,
      count: byGuest.filter((rows) => rows.some((r) => r.attending === "yes" && r.meal_option_id === meal.id)).length,
    }));
    expect(mealCounts(active, meals)).toEqual(expected);
    const { attending, declined } = guestStanding(active);
    byGuest.forEach((rows, i) => {
      expect(attending.has(String(i))).toBe(rows.some((r) => r.attending === "yes"));
      expect(declined.has(String(i))).toBe(rows.length > 0 && rows.every((r) => r.attending === "no"));
    });
  }));
});

it("ignores arbitrary non-guest activity before applying the feed limit", () => {
  fc.assert(fc.property(fc.array(fc.string()), fc.nat(12), (verbs, limit) => {
    const replies = verbs.map((v) => ({ action: "rsvp." + v }));
    const rows = replies.flatMap((r) => [{ action: "budget." + r.action }, { action: "payment." + r.action }, r]);
    expect(selectGuestFeed(rows, limit)).toEqual(replies.slice(0, limit));
  }));
});

it("rejects pattern characters at every position of an invite code", () => {
  fc.assert(fc.property(fc.stringMatching(/^[A-Z0-9-]{4,12}$/), fc.nat(), (code, n) => {
    expect(normalizeInviteCode(" " + code + " ")).toBe(code);
    for (const c of ["*", "%", "_", "\\"]) {
      const at = n % code.length;
      expect(normalizeInviteCode(code.slice(0, at) + c + code.slice(at + 1))).toBeNull();
    }
  }));
});

it("keeps accepted document sizes within the upload limit and download names on one path segment", () => {
  fc.assert(fc.property(fc.string(), fc.nat(DOCUMENT_MAX_BYTES * 2), (raw, size) => {
    const name = raw + "/\\\r\n.pdf";
    const type = "application/pdf";
    expect(documentFileError({ name, type, size }) === null).toBe(size > 0 && size <= DOCUMENT_MAX_BYTES);
    const download = documentDownloadName(name, type);
    expect(download).toMatch(/\.pdf$/i);
    expect(download).not.toMatch(/[\x00-\x1f\x7f/\\]/);
  }));
});
