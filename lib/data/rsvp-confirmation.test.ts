import { createClient } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";
import { saveRsvp } from "@/app/(guest)/rsvp/h/[token]/actions";
import { sendConfirmationEmail } from "@/lib/email/send";
import { defaultScope } from "./scope";

vi.mock("./scope", () => ({ defaultScope: vi.fn() }));
vi.mock("@/lib/limiter", () => ({ rateLimit: async () => ({ ok: true }), invalidateCache: vi.fn() }));
vi.mock("@/lib/email/send", () => ({ sendConfirmationEmail: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const guest_id = crypto.randomUUID();
const event_id = crypto.randomUUID();
const draft = { complete: true, responses: [{ guest_id, event_id, attending: "no" as const }] };

it.each(["eligible", "suppressed", "failed", "replay"] as const)(
  "checks the current contact after commit and preserves success (%s)", async (mode) => {
    const requests: URL[] = [];
    const db = createClient("https://example.test", "test", { global: { fetch: async (url) => {
      const request = new URL(String(url));
      requests.push(request);
      if (request.pathname.endsWith("households")) return Response.json([{
        id: "family", email: "old@example.test", preferred_locale: "en", rsvp_revision: "1",
        guests: [{ id: guest_id, age_type: "adult", guest_event_responses: [] }],
        household_event_invites: [{ events: { id: event_id } }],
        weddings: { timezone: "UTC", rsvp_deadline: null, meal_options: [], rsvp_questions: [] },
      }]);
      if (request.pathname.endsWith("submit_guest_rsvp")) return Response.json({
        status: "declined", revision: "2", replayed: mode === "replay",
      });
      if (mode === "failed") return Response.json({ message: "unavailable" }, { status: 400 });
      return Response.json(mode === "eligible" ? [
        { id: "family", email: "current@example.test", preferred_locale: "es" },
      ] : []);
    } } });
    vi.mocked(defaultScope).mockReturnValue({ weddingId: "test", db });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await saveRsvp("token", { ...draft, complete: false }, "1")).toEqual({ ok: false, error: "incomplete_rsvp" });
    expect(requests).toHaveLength(0);
    expect(await saveRsvp("token", draft, "1")).toMatchObject({ ok: true, status: "declined" });
    expect(requests).toHaveLength(mode === "replay" ? 2 : 3);
    if (mode !== "replay") {
      expect(requests[2].pathname).toContain("rpc/campaign_eligible");
      expect(requests[2].searchParams.get("access_token")).toBe("eq.token");
      expect(requests[2].searchParams.get("id")).toBe("eq.family");
    }
    expect(log).toHaveBeenCalledTimes(mode === "failed" ? 1 : 0);
    if (mode === "eligible") {
      expect(sendConfirmationEmail).toHaveBeenCalledExactlyOnceWith({
        to: "current@example.test", locale: "es", accessToken: "token", hotelRecsUrl: null,
      });
    } else expect(sendConfirmationEmail).not.toHaveBeenCalled();
  },
);
