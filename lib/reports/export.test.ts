import fc from "fast-check";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/export/[report]/route";
import { search } from "@/lib/data/households";
import { recentGuestActivity } from "@/lib/data/activity";
import { buildReport, reports } from "./guest";

const admin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: admin }));
vi.mock("@/lib/supabase/admin", () => ({ adminDb: () => scope.db }));

// Use the Supabase query builder, replacing its transport with synthetic pages.
let records: Record<string, object[]>;
let failPage: number | undefined;
let calls: URL[];
const scope = {
  weddingId: "w1",
  db: createClient("https://database.example", "fake-api-key", { global: {
    fetch: async input => {
      const url = new URL(String(input));
      calls.push(url);
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      if (offset === failPage) return Response.json({ message: "offline" }, { status: 500 });
      const table = url.pathname.split("/").at(-1)!;
      return Response.json(records[table].slice(offset, offset + limit));
    },
  } }),
};
const download = (report: string, format = "csv") => GET(
  new Request(`https://app.example/api/export/${report}?dl=test&format=${format}`),
  { params: Promise.resolve({ report }) },
);

beforeEach(() => {
  admin.mockResolvedValue({ weddingId: "w1", role: "viewer" });
  calls = [];
  failPage = undefined;
  const guest = { id: "g1", first_name: "Test", last_name: "Guest", household_id: "h1", age_type: "adult" };
  records = {
    households: [{ id: "h1", display_name: "House", guests: [guest], rsvp_status: "completed" }],
    events: ["A", "B"].map(id => ({ id, name: id, rsvp_enabled: true })),
    household_event_invites: ["A", "B"].map(event_id => ({ event_id, household_id: "h1" })),
    guest_event_responses: ["B", "A", "old"].map(event_id => ({
      guest_id: "g1", event_id, meal_option_id: event_id, attending: "yes",
    })),
    meal_options: ["A", "B"].map(id => ({ id, name: "Dish " + id, event_id: id })),
    seat_assignments: ["A", "B", "old"].map(event_id => ({ guest_id: "g1", event_id, table_id: event_id })),
    seating_tables: ["A", "B", "old"].map(id => ({ id, event_id: id, name: "Table " + id })),
    activity_log: [],
  };
});

describe("viewer exports", () => {
  it("orders every address by postal fields, never JSON key order or source", async () => {
    const entries = Object.entries({ source: "csv", street: "1 Main", city: "City", state: "CA", zip: "12345", country: "USA" });
    await fc.assert(fc.asyncProperty(fc.shuffledSubarray(entries, { minLength: entries.length }), async pairs => {
      records.households = [{ display_name: "=formula", mailing_address: Object.fromEntries(pairs) }];
      const res = await download("addresses");
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toContain("export_download=test");
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(await res.text()).toBe('Household,Contact,Address,Email,Phone\r\n\'=formula,,"1 Main, City, CA, 12345, USA",,');
    }), { numRuns: 40 });
    expect(calls).toHaveLength(40);
    for (const url of calls) {
      expect(url.pathname).toMatch(/households$/);
      expect(url.searchParams.get("wedding_id")).toBe("eq.w1");
      expect(url.searchParams.get("archived_at")).toBe("is.null");
      expect(url.searchParams.get("select")).not.toContain("access_token");
    }
  });

  it.each(reports)("allows a viewer to download %s", async report => {
    expect((await download(report)).status).toBe(200);
    expect(calls.every(url => url.searchParams.get("wedding_id") === "eq.w1")).toBe(true);
  });

  it("returns the XLSX file and refuses unknown reports before a table read", async () => {
    expect((await download("unknown")).status).toBe(404);
    expect(calls).toHaveLength(0);
    const file = await download("addresses", "xlsx");
    expect(new Uint8Array(await file.arrayBuffer()).slice(0, 2)).toEqual(new Uint8Array([80, 75]));
  });

  it("does not return a download receipt or partial rows after a second-page failure", async () => {
    records.households = Array(501).fill({ display_name: "House" });
    failPage = 500;
    const res = await download("addresses");
    expect(res.status).toBe(500);
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(res.headers.has("content-disposition")).toBe(false);
  });
});

it("joins seats and meals on guest and event and ignores an old invitation", async () => {
  for (const report of ["seating", "caterer"] as const) {
    const { rows } = await buildReport(scope, report);
    expect(rows).toHaveLength(2);
    for (const event of ["A", "B"]) {
      expect(rows).toContainEqual(expect.objectContaining({ Event: event, Table: "Table " + event, Meal: "Dish " + event }));
    }
  }
});

it("lists only invited guests as pending when no response row exists", async () => {
  records.guest_event_responses = [];
  expect((await buildReport(scope, "pending")).rows).toHaveLength(1);
  records.household_event_invites = [];
  expect((await buildReport(scope, "pending")).rows).toHaveLength(0);
});

it("puts each guest in exactly one report for every pair of event replies", async () => {
  const replies = ["yes", "no", "pending"];
  const reports = ["attending", "declined", "pending"] as const;
  for (const a of replies) for (const b of replies) {
    records.guest_event_responses = [a, b].map((attending, i) => ({
      guest_id: "g1", event_id: i ? "B" : "A", attending,
    }));
    const expected = [a, b].includes("yes") ? "attending" : a === "no" && b === "no" ? "declined" : "pending";
    for (const report of reports) {
      expect((await buildReport(scope, report)).rows, `${report} for ${a}/${b}`).toHaveLength(report === expected ? 1 : 0);
    }
  }
});

it("applies the guest filter and limit after the final page", async () => {
  records.households = [...Array(1000).fill(records.households[0]), { id: "empty", guests: [] }];
  expect(await search(scope, { filter: "missing_guests", limit: 1 })).toEqual([{ id: "empty", guests: [] }]);
  expect(calls.map(url => url.searchParams.get("offset"))).toEqual(["0", "500", "1000"]);
  expect(calls.every(url => url.searchParams.get("order") === "display_name.asc,id.asc")).toBe(true);
});

it("filters guest activity in PostgreSQL before the feed limit", async () => {
  await recentGuestActivity(scope, 8);
  expect(calls[0].searchParams.get("or")).toContain("action.like.rsvp.*");
  expect(calls[0].searchParams.get("or")).toContain("action.like.plus\\_one.*");
  expect(calls[0].searchParams.get("limit")).toBe("8");
});
