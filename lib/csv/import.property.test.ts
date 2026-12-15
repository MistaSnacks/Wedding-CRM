import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { commitCsvImport } from "@/app/admin/(dashboard)/imports/actions";
import { ReviewStep } from "@/components/admin/import/ReviewStep";
import { openPlusOneSlots, validateSubmission } from "@/lib/domain/invitation-rules";
import { forWedding } from "@/lib/data/scope";
import { summarize, validateCsv } from "./index";

vi.mock("@/lib/admin-auth", () => ({ requireEditor: async () => ({ weddingId: "w", userId: "admin" }) }));
vi.mock("@/lib/data/scope", () => ({ forWedding: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const mapping = { firstName: "first", lastName: "last", envelope: "env", household: "family",
  email: "email", maxPartySize: "max", plusOneSlots: "extra", isPlusOne: "plus", meal: "meal",
  tags: [{ column: "tag" }], events: [{ column: "reply", eventId: "e" }] };
const context = { events: [{ id: "e", name: "Lunch" }], mealOptions: [{ id: "m", name: "Rice" }] };

it("preserves every named guest, usable seat, tag and household exclusion despite conflicting family labels", () => {
  const guest = fc.record({ plus: fc.boolean(), excluded: fc.boolean(), label: fc.nat(10) });
  fc.assert(fc.property(fc.array(guest, { minLength: 1 }), fc.nat(8), fc.integer({ min: -8, max: 8 }),
    (guests, blanks, slots) => {
      const named = guests.map((g, i) => ({
        first: "Guest" + i, last: "Test", family: "Family" + g.label, env: i % 2 ? "one  ENV" : " One Env ",
        tag: "T" + g.label, plus: g.plus ? "yes" : "", meal: " RICE ", extra: String(slots),
        reply: g.excluded ? "not invited" : "yes",
      }));
      const rows = [...Array.from({ length: blanks }, () => ({ family: named[0].family })), ...named];
      const result = validateCsv(rows, mapping, context);
      const available = blanks + Math.max(0, slots);
      expect(result.ok).toBe(true);
      expect(summarize(result, rows, mapping)).toMatchObject({
        invitations: 1, namedGuests: guests.length, unnamedSeats: available,
      });
      const [h] = result.households;
      expect(h.tags).toEqual([...new Set(named.map((row) => row.tag))]);
      expect(h.plusOneSlots).toBe(available + guests.filter((g) => g.plus).length);
      expect(h.maxPartySize).toBe(available + guests.length);
      const excluded = guests.some((g) => g.excluded);
      expect(h.notInvitedEventIds).toEqual(excluded ? ["e"] : []);
      for (const g of h.guests) {
        expect(g.mealOptionId).toBe("m");
        expect(g.attendingByEventId).toEqual(excluded ? {} : { e: "yes" });
      }
      const known = h.guests.map((g) => ({ id: g.firstName, origin: g.origin! }));
      expect(openPlusOneSlots(h, known)).toBe(available);
      expect(validateSubmission(h, known, known.map(({ id }) => ({ guestId: id })))).toEqual({ ok: true });
    }));
});

it("counts each skipped row once and explains what a partial import omits", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 2, max: 12 }),
    fc.constantFrom("email", "capacity", "both", "overflow"), (extra, count, issue) => {
      const bad = Array.from({ length: count }, (_, i) => ({
        first: "Guest" + i, last: "Test", env: "bad", email: ["email", "both"].includes(issue) ? "bad" : "",
        max: issue === "overflow" ? "2147483648" : issue === "email" ? "" : String(count - 1),
      }));
      const rows = [{ first: "Valid", last: "Guest", extra: String(extra) }, ...bad];
      const summary = summarize(validateCsv(rows, mapping, context), rows, mapping);
      expect(summary.preview.map((h) => h.guests)).toEqual([["Valid Guest"]]);
      expect(summary.problems.errors.map((e) => e.line)).toEqual(bad.map((_, i) => i + 3));
      const noop = () => {};
      const html = renderToStaticMarkup(createElement(ReviewStep, {
        summary, filename: "guests.csv", importing: false, needsColumns: false, onImport: noop,
        onStartOver: noop, onDownloadProblems: noop, fixFor: () => null, onFix: noop,
        fixed: [], warningsAdded: 0, columnMatches: null,
      }));
      expect(html).toContain(`${extra} more ${extra === 1 ? "seat is" : "seats are"} held for`);
      expect(html).toContain(`Those ${count} rows won’t be included.`);
      expect(html).toContain("by hand");
    }), { numRuns: 24 });
});

it("refuses stale previews and only commits the valid invitations once across retries", async () => {
  await fc.assert(fc.asyncProperty(fc.nat(), fc.constantFrom("success", "lost reply", "rollback"),
    async (id, outcome) => {
      const rows = [{ first: "Guest" + id, last: "Test", meal: "Rice" }, { first: "No surname", last: "", meal: "" }];
      const runs: { id: string; source_fingerprint: string; status: string }[] = [];
      const payloads: unknown[] = [];
      const counts = { households: 1, guests: 1 };
      // Use the real PostgREST client with a local transport. The SQL suite
      // checks the unique index and transaction, this checks caller behavior.
      const db = createClient("https://example.invalid", "test", { global: { fetch: async (url, init) => {
        const { pathname, searchParams } = new URL(String(url));
        const table = pathname.split("/").pop();
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (table === "events") return Response.json(context.events);
        if (table === "meal_options") {
          expect(searchParams.get("is_active")).toBe("eq.true");
          return Response.json(context.mealOptions);
        }
        if (table === "activity_log") return Response.json(null);
        if (table === "imports" && init?.method === "POST") {
          const run = { ...body, id: String(runs.length) };
          runs.push(run);
          return Response.json(run);
        }
        if (table === "import_households") {
          const run = runs[Number(body.p_run_id)];
          const duplicate = runs.some((r) => r.status === "committed" && r.source_fingerprint === run.source_fingerprint);
          if (!duplicate && outcome !== "rollback") {
            run.status = "committed";
            payloads.push(body.p_households);
            if (outcome === "success") return Response.json(counts);
          }
          return Response.json({ message: "RPC error" }, { status: 400 });
        }
        const matches = runs.filter((run) => [...searchParams].every(([k, v]) =>
          k === "select" || v === "eq." + run[k as keyof typeof run]));
        if (table === "imports" && init?.method === "PATCH") {
          matches.forEach((run) => Object.assign(run, body));
          return Response.json(null);
        }
        return Response.json(matches.map(() => ({ stats: counts })));
      } } });
      vi.mocked(forWedding).mockReturnValue({ weddingId: "w", db });
      expect((await commitCsvImport("a", rows, mapping, { ...context, events: [] })).ok).toBe(false);
      expect((await commitCsvImport("a", [rows[1]], mapping, context)).ok).toBe(false);
      expect(runs).toHaveLength(0);
      const result = await commitCsvImport("a", rows, mapping, context);
      expect(result.ok).toBe(outcome !== "rollback");
      const reversed = rows.map((row) => Object.fromEntries(Object.entries(row).reverse()));
      const retry = await commitCsvImport("renamed", reversed, mapping, context);
      expect(runs).toHaveLength(2);
      expect(runs[0].source_fingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(runs[0].source_fingerprint).toBe(runs[1].source_fingerprint);
      if (outcome === "rollback") {
        expect(retry.ok).toBe(false);
        expect(payloads).toHaveLength(0);
        expect(runs.map((r) => r.status)).toEqual(["failed", "failed"]);
      } else {
        expect(retry).toEqual({ ...counts, ok: true, replayed: true });
        expect(payloads).toMatchObject([[{ guests: [{ firstName: rows[0].first, mealOptionId: "m" }] }]]);
        expect(runs.map((r) => r.status)).toEqual(["committed", "failed"]);
      }
    }), { numRuns: 18, seed: 7795706 });
});
