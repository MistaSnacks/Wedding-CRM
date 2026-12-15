import fc from "fast-check";
import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { rememberLocale, saveRsvp } from "@/app/(guest)/rsvp/h/[token]/actions";
import HouseholdRsvpPage from "@/app/(guest)/rsvp/h/[token]/page";
import { toFields, toInstant } from "@/components/admin/events/when";
import { defaultScope } from "@/lib/data/scope";
import { createGuestSession } from "@/lib/guest-session";
import { calendarDayIn, rsvpDeadlineNotice } from "./wedding-date";

vi.mock("@/app/(guest)/rsvp/h/[token]/actions", () => ({
  saveRsvp: vi.fn(), rememberLocale: vi.fn(),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "en", useTranslations: () => (key: string) => key,
}));
vi.mock("@/lib/data/scope", () => ({ defaultScope: vi.fn() }));
vi.mock("@/lib/guest-session", () => ({ createGuestSession: vi.fn() }));

const dates = fc.date({
  min: new Date("2026-01-01"), max: new Date("2029-01-01"), noInvalidDate: true,
}).map((d) => d.toISOString().slice(0, 10));
const zones = fc.constantFrom("America/Los_Angeles", "Asia/Ho_Chi_Minh", "America/Mexico_City");

it("preserves date-only and timed events at the venue without writes during render", async () => {
  await fc.assert(fc.asyncProperty(dates, zones, fc.uuid(), async (day, timeZone, token) => {
    const times = ["", "18:30"];
    const events = times.map((time, sort_order) => ({
      id: String(sort_order), name: "Party", starts_at: toInstant(day, time, timeZone)!,
      sort_order, venue_name: null, rsvp_enabled: true, seating_published_at: null,
    }));
    const db = createClient("https://example.invalid", "test", { global: { fetch: async (url) => {
      const query = new URL(String(url)).searchParams;
      expect(query.get("access_token")).toBe("eq." + token);
      expect(query.get("weddings.rsvp_questions.is_active")).toBe("eq.true");
      expect(query.get("weddings.rsvp_questions.scope")).toBe("eq.household");
      return Response.json([{
        id: "h", display_name: "Test", max_party_size: 1, plus_one_slots: 0,
        preferred_locale: "es", rsvp_revision: "1",
        guests: [{ id: "g", first_name: "A", last_name: "Test", origin: "named",
          age_type: "adult", dietary_restrictions: null, guest_event_responses: [] }],
        household_event_invites: events.map((event) => ({ events: event })),
        weddings: { timezone: timeZone, rsvp_deadline: null, meal_options: [], rsvp_questions: [] },
      }]);
    } } });
    vi.mocked(defaultScope).mockReturnValue({ db, weddingId: "w" });
    const page = await HouseholdRsvpPage({ params: Promise.resolve({ token }) });
    const html = renderToStaticMarkup(page);
    for (const [i, event] of events.entries()) {
      expect(toFields(event.starts_at, timeZone)).toEqual({ date: day, time: times[i] });
      const expected = new Intl.DateTimeFormat("en-US", {
        month: "short", day: "numeric", timeZone,
        ...(i === 0 ? {} : { hour: "numeric", minute: "2-digit" }),
      }).format(new Date(event.starts_at));
      expect(html).toContain(`>${expected}</span>`);
    }
    expect(rememberLocale).not.toHaveBeenCalled();
    expect(saveRsvp).not.toHaveBeenCalled();
    expect(createGuestSession).not.toHaveBeenCalled();
  }), { numRuns: 20, seed: 987 });
});

it("counts dates at the venue and closes at the exact deadline", () => {
  fc.assert(fc.property(dates, zones, (day, timeZone) => {
    const deadline = toInstant(day, "23:59", timeZone)!;
    const ms = Date.parse(deadline);
    expect(calendarDayIn(new Date(ms), timeZone)).toBe(day);
    expect(rsvpDeadlineNotice(deadline, new Date(ms - 1), timeZone))
      .toEqual({ label: "RSVPs close today", closed: false });
    expect(rsvpDeadlineNotice(deadline, new Date(ms), timeZone))
      .toEqual({ label: "RSVPs closed", closed: true });
  }), { seed: 84 });
});
