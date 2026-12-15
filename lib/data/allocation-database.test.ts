import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { expect, it, vi } from "vitest";
import { seedTargets, setBudgetTotal } from "@/app/admin/(dashboard)/budget/actions";
import { adminDb } from "@/lib/supabase/admin";
import { createTestDatabase } from "@/lib/testing/database";

vi.mock("@/lib/supabase/admin", () => ({ adminDb: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({ requireEditor: () => ({ weddingId: wedding, userId: null }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const wedding = "11111111-1111-1111-1111-111111111111";

it("rejects a stale split without changing any target, total or audit row", async () => {
  const db = await createTestDatabase();
  try {
    await db.exec("begin");
    // Each RPC gets its own transaction boundary inside the editable fixture.
    vi.mocked(adminDb).mockReturnValue(createClient("https://database.example", "test", { global: {
      fetch: async (url, init) => {
        if (!String(url).endsWith("/rpc/allocate_budget")) return Response.json({}, { status: 400 });
        const p = JSON.parse(String(init?.body));
        await db.exec("savepoint rpc");
        try {
          await db.query("select allocate_budget($1,$2,$3,$4,$5,$6)", [
            p.p_wedding, p.p_total, p.p_previous_total, JSON.stringify(p.p_updates), JSON.stringify(p.p_new), p.p_actor,
          ]);
          return new Response(null, { status: 204 });
        } catch (e) {
          await db.exec("rollback to savepoint rpc");
          return Response.json({ message: (e as Error).message }, { status: 400 });
        } finally {
          await db.exec("release savepoint rpc");
        }
      },
    } }));
    const snapshot = async () => (await db.query<{
      total: number | null; logs: number;
      categories: { id: string; name: string; previous: number | null; isContingency: boolean }[];
    }>(`select budget_total_cents::int total,
      (select count(*)::int from activity_log where wedding_id=w.id and action='budget.seeded') logs,
      (select jsonb_agg(jsonb_build_object('id',id,'name',name,'previous',target_cents,'isContingency',is_contingency)
        order by id) from budget_categories where wedding_id=w.id) categories
      from weddings w where id=$1`, [wedding])).rows[0];

    const before = await snapshot();
    const form = new FormData();
    form.set("total", "100");
    form.set("slices", JSON.stringify(before.categories.map(c => ({ ...c, pct: c.isContingency ? 100 : 0 }))));
    const save = () => seedTargets(before.total, { ok: true }, form);
    const edits = [
      "update weddings set budget_total_cents=0 where id=$1",
      "update budget_categories set target_cents=0 where wedding_id=$1 and is_contingency",
      "update budget_categories set name=name || ' edited' where wedding_id=$1 and is_contingency",
      "insert into budget_categories(wedding_id,slug,name) values($1,'extra','Extra')",
    ];
    for (const edit of edits) {
      await db.exec("savepoint fixture");
      await db.query(edit, [wedding]);
      const current = await snapshot();
      expect(current).not.toEqual(before);
      expect((await save()).fieldErrors?.form).toMatch(/budget changed/i);
      expect(await snapshot()).toEqual(current);
      await db.exec("rollback to savepoint fixture");
    }
    expect((await save()).ok).toBe(true);
    const saved = await snapshot();
    expect(saved.total).toBe(10000);
    expect(saved.logs).toBe(before.logs + 1);
    expect(saved.categories.map(c => c.previous)).toEqual(before.categories.map(c => c.isContingency ? 10000 : 0));
    expect((await save()).ok).toBe(false);
    expect(await snapshot()).toEqual(saved);
  } finally {
    await db.exec("rollback");
    await db.close();
  }
}, 30_000);

it("a total-only save only updates the value shown at review, including zero and unset", async () => {
  await fc.assert(fc.asyncProperty(fc.option(fc.nat(100_000)), async previous => {
    const requests: URL[] = [];
    vi.mocked(adminDb).mockReturnValue(createClient("https://database.example", "test", { global: {
      fetch: async url => {
        requests.push(new URL(String(url)));
        return Response.json([]); // The other tab changed the total.
      },
    } }));
    const form = new FormData();
    form.set("total", "99");
    const result = await setBudgetTotal(previous, { ok: true }, form);
    expect(result.fieldErrors?.form).toMatch(/budget changed/i);
    expect(requests).toHaveLength(1);
    expect(requests[0].searchParams.get("budget_total_cents")).toBe(previous === null ? "is.null" : "eq." + previous);
  }), { numRuns: 10, examples: [[null], [0]] });
});
