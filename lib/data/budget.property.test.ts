import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DeltaCell } from "@/components/admin/budget/DeltaCell";
import { CategoryBars } from "@/components/admin/budget/CategoryBars";
import { assembleTree, rollUpBudget } from "./budget-rules";
import { updatePayment } from "./budget";

const amount = fc.nat(1_000_000);
const price = fc.option(amount);
const line = fc.record({ estimated_cents: price, quoted_cents: price, contracted_cents: price, paid: amount });
const category = { id: "cat", name: "Food", is_contingency: false, sort_order: 0, benchmark_cents: 0, target_cents: null };

it("conserves each line's paid and due cents and preserves unknown prices through the totals", () => {
  fc.assert(fc.property(fc.array(line), price, (lines, target) => {
    const items = lines.map(({ paid, ...costs }, i) => ({
      id: String(i), category_id: "cat", vendor_id: null, name: "Item", benchmark_cents: null,
      currency: "USD", pending_guest_count: false, sort_order: i, ...costs,
    }));
    const payments = lines.flatMap(({ paid }, i) => paid === 0 ? [] : [{
      id: "p" + i, item_id: String(i), label: "Final", amount_cents: paid,
      due_date: null, paid: true, paid_on: "2026-10-01",
    }]);
    const tree = assembleTree([category, { ...category, id: "empty", target_cents: target }],
      items, payments, new Date("2026-10-02"), "UTC");
    const totals = rollUpBudget(tree, null);
    const due = lines.map((l) => {
      const cost = l.contracted_cents ?? l.quoted_cents ?? l.estimated_cents;
      return cost === null && !l.paid ? null : Math.max(0, (cost ?? 0) - l.paid);
    });
    const expectedPaid = lines.reduce((sum, l) => sum + l.paid, 0);
    const expectedDue = due.reduce<number>((sum, d) => sum + (d ?? 0), target ?? 0);
    expect(tree[0].items.map((i) => i.known.remainingCents)).toEqual(due);
    expect(tree[1].known.remainingCents).toBe(target);
    expect(totals.known.remainingCents).toBe([target, ...due].every((d) => d === null) ? null : expectedDue);
    expect(totals.paidCents).toBe(expectedPaid);
    expect(totals.dueCents).toBe(expectedDue);
    expect(totals.forecastCents).toBe(expectedPaid + expectedDue);
  }));
});

it("never labels a price above a zero benchmark as an overspend in either view", () => {
  fc.assert(fc.property(amount, (target_cents) => {
    const categories = assembleTree([{ ...category, target_cents }], [], [], new Date(0), "UTC");
    const benchmarkLabel = "Reference";
    const cell = renderToStaticMarkup(createElement(DeltaCell, { delta: categories[0].benchmark, benchmarkLabel }));
    const bars = renderToStaticMarkup(createElement(CategoryBars, { categories, benchmarkLabel }));
    expect(cell).toContain(">—</span>");
    expect(bars).toContain("Reference didn’t spend anything here");
  }), { numRuns: 20 });
});

it("a date edit can move a payment but never toggles its paid flag", async () => {
  const day = fc.date({ min: new Date("2025-01-01"), max: new Date("2028-12-31"), noInvalidDate: true })
    .map((d) => d.toISOString().slice(0, 10));
  await fc.assert(fc.asyncProperty(fc.option(day), fc.option(day), async (paid_at, edit) => {
    const payment = { id: "p", budget_item_id: "i", label: "Final", amount_cents: 300, paid_at };
    const db = createClient("https://example.invalid", "test", { global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith("budget_items")) return Response.json([{ contracted_cents: 200 }]);
      if (pathname.endsWith("activity_log")) return Response.json(null);
      if (init?.method === "PATCH") return Response.json({ ...payment, ...JSON.parse(String(init.body)) });
      return Response.json(searchParams.has("id") ? [payment] : []);
    } } });
    const result = await updatePayment({ weddingId: "w", db }, "p", { paidOn: edit });
    expect(result.payment.paid_at).toBe(paid_at ? edit ?? paid_at : null);
    expect(result.warning).toMatch(/more than the cost/);
  }), { numRuns: 32 });
});
