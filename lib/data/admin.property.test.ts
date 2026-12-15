import fc from "fast-check";
import { redirect } from "next/navigation";
import { expect, it, vi } from "vitest";
import { createHousehold } from "@/app/admin/(dashboard)/guests/actions";
import { setEventScope, setHouseholdInvite } from "@/app/admin/(dashboard)/events/actions";
import { assignGuest, createTable, removeTable, saveTablePosition, setSeatingPublished,
  unassignGuest, assignHousehold } from "@/app/admin/(dashboard)/seating/actions";
import { splitIntoDeposit } from "@/app/admin/(dashboard)/budget/actions";
import { requireEditor } from "@/lib/admin-auth";
import { centsToInputValue } from "@/lib/format/money";
import { forWedding } from "./scope";

vi.mock("@/lib/admin-auth", () => ({ requireEditor: vi.fn() }));
vi.mock("@/lib/data/scope", () => ({ forWedding: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const editor = { weddingId: "w", userId: "a", email: "admin@example.test", role: "editor" as const };
function setup() {
  vi.clearAllMocks();
  vi.mocked(requireEditor).mockResolvedValue(editor);
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  vi.mocked(forWedding).mockReturnValue({ weddingId: "w", db: { rpc } as unknown as ReturnType<typeof forWedding>["db"] });
  return rpc;
}

it("creates one atomic manual household with room for every guest, or rejects empty names before writing", async () => {
  await fc.assert(fc.asyncProperty(fc.uuid(), fc.nat(8), fc.nat(4), async (operationId, n, slots) => {
    const rpc = setup();
    const form = new FormData();
    form.set("display_name", "Family");
    form.set("operation_id", operationId);
    form.set("guest_names", [" ", ...Array.from({ length: n }, (_, i) => "  Person" + i + "   Test"), "\t"].join("\n"));
    form.set("max_party_size", "1");
    form.set("plus_one_slots", String(slots));
    await expect(createHousehold(form)).rejects.toMatchObject({
      digest: expect.stringContaining(n ? "/admin/guests;" : "missing_guests"),
    });
    expect(rpc).toHaveBeenCalledTimes(n ? 1 : 0);
    if (n) expect(rpc).toHaveBeenCalledWith("create_household_atomic", {
      p_operation_id: operationId, p_wedding_id: "w", p_actor_id: "a",
      p_input: expect.objectContaining({
        maxPartySize: n + slots, plusOneSlots: slots,
        guests: Array.from({ length: n }, (_, i) => ({ firstName: "Person" + i, lastName: "Test" })),
      }),
    });
  }));
});

it("leaves visibility exceptions untouched and sends only the changed household", async () => {
  await fc.assert(fc.asyncProperty(fc.uuid(), fc.uuid(), fc.boolean(), fc.boolean(), async (event, household, all, add) => {
    const rpc = setup();
    expect((await setEventScope(event, all)).ok).toBe(true);
    expect((await setHouseholdInvite(household, event, add)).ok).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(1, "save_event", {
      p_wedding_id: "w", p_actor_id: "a", p_event_id: event, p_visibility: all ? "all" : "invited_only",
      p_fields: null, p_revision: null,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "apply_event_invite_delta", {
      p_wedding_id: "w", p_actor_id: "a", p_event_id: event,
      p_add: add ? [household] : [], p_remove: add ? [] : [household],
    });
  }));
});

it("propagates session redirects and returns an explicit failed write on every seating action", async () => {
  await fc.assert(fc.asyncProperty(fc.uuid(), async (id) => {
    setup();
    for (const action of [
      () => createTable(id, "Table", 5), () => saveTablePosition(id, 0, 0), () => removeTable(id),
      () => assignGuest(id, id, id), () => assignHousehold([id], id, id), () => unassignGuest(id, id),
      () => setSeatingPublished(id, true), () => setEventScope(id, true),
    ]) {
      vi.mocked(requireEditor).mockImplementationOnce(async () => redirect("/admin/login"));
      await expect(action()).rejects.toMatchObject({ digest: expect.stringContaining("/admin/login") });
      vi.mocked(requireEditor).mockRejectedValueOnce(new Error("Read-only access."));
      await expect(action()).resolves.toMatchObject({ ok: false, message: expect.any(String) });
    }
    expect(forWedding).not.toHaveBeenCalled();
  }), { numRuns: 10 });
});

it("sends one exact deposit split or refuses an empty, full or excessive deposit before writing", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 10_000_000 }), fc.nat(), async (total, n) => {
    const rpc = setup();
    const send = (deposit: number) => splitIntoDeposit("item", {
      total: centsToInputValue(total), deposit: centsToInputValue(deposit), depositDue: null, balanceDue: null,
    });
    for (const invalid of [0, total, total + 1]) expect((await send(invalid)).ok).toBe(false);
    const deposit = 1 + n % (total - 1);
    expect((await send(deposit)).ok).toBe(true);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("split_budget_line", expect.objectContaining({
      p_wedding: "w", p_item: "item", p_total: total, p_deposit: deposit,
    }));
  }));
});
