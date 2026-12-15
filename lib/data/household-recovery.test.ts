import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import HouseholdDetailPage from "@/app/admin/(dashboard)/guests/[householdId]/page";
import { forWedding } from "./scope";

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: async () => ({ role: "editor", weddingId: "test" }) }));
vi.mock("@/lib/data/scope", () => ({ forWedding: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: () => ({ NEXT_PUBLIC_APP_URL: "https://example.test" }) }));

const householdId = "11111111-1111-1111-1111-111111111111";
const page = () => HouseholdDetailPage({ params: Promise.resolve({ householdId }), searchParams: Promise.resolve({}) });
function setup(mode: "empty" | "absent" | "failed") {
  const tables: string[] = [];
  const db = createClient("https://example.test", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url) => {
      const table = new URL(String(url)).pathname.split("/").at(-1)!;
      tables.push(table);
      if (table === "weddings") return Response.json({ timezone: "UTC" });
      if (table !== "households") return Response.json([]);
      if (mode === "failed") return Response.json({ message: "Database unavailable" }, { status: 400 });
      if (mode === "absent") return Response.json([]);
      return Response.json([{
        id: householdId, display_name: "Test Family", guests: [], invite_code: "TEST", rsvp_status: "pending",
        max_party_size: 1, plus_one_slots: 0,
      }]);
    } },
  });
  vi.mocked(forWedding).mockReturnValue({ weddingId: "test", db });
  return tables;
}

it("opens an empty household for repair without a guest_id in () query or a share link", async () => {
  const tables = setup("empty");
  const html = renderToStaticMarkup(await page());
  expect(tables).not.toContain("guest_event_responses");
  expect(html).toContain("Add guest");
  expect(html).toContain("This household cannot RSVP");
  expect(html).not.toContain("Copy RSVP link");
});

it("reserves the 404 for a missing household and offers a retry on a failed read", async () => {
  setup("absent");
  await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  setup("failed");
  expect(renderToStaticMarkup(await page())).toContain("Try again");
});
