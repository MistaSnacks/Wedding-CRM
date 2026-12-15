import { expect, it } from "vitest";
import { createTestDatabase } from "@/lib/testing/database";
import type { WeddingScope } from "./scope";
import { createWithGuests } from "./households";
import { create } from "./guests";
import { guestPayloadSchema } from "./rsvp";

it("creates guests, invitations and replies atomically and retries a plus-one without consuming another seat", async () => {
  const db = await createTestDatabase();
  try {
    const weddingId = "11111111-1111-1111-1111-111111111111";
    await db.exec("update weddings set rsvp_deadline = null");
    // Use the real argument names and serialization from both application helpers.
    const rpc = async (name: string, args: Record<string, unknown>) => {
      const sql = name === "create_guest_atomic"
        ? "select create_guest_atomic($1, $2, $3, $4) as result"
        : "select create_household_atomic($1, $2, $3, $4) as result";
      const { rows } = await db.query<{ result: unknown }>(sql, [args.p_wedding_id, JSON.stringify(args.p_input), args.p_actor_id, args.p_operation_id]);
      return { data: rows[0].result, error: null };
    };
    const scope = { weddingId, db: { rpc } } as unknown as WeddingScope;
    const input = {
      displayName: "Test Household", plusOneSlots: 1, operationId: crypto.randomUUID(),
      guests: [{ firstName: "Taylor", lastName: "Test" }],
    };
    await expect(createWithGuests(scope, { ...input, guests: [] })).rejects.toThrow(/at least one guest/);
    const { id } = await createWithGuests(scope, input);
    expect(await createWithGuests(scope, input)).toEqual({ id });
    const roster = () => db.query<{ id: string }>("select id from guests where household_id=$1", [id]);
    const guest = (await roster()).rows[0];
    await expect(db.query("delete from guests where id=$1", [guest.id])).rejects.toThrow(/last_guest/);
    const add = { householdId: id, firstName: "Alex", lastName: "Test", operationId: crypto.randomUUID() };
    const second = await create(scope, add);
    expect((await create(scope, add)).id).toBe(second.id);
    const guests = (await roster()).rows;
    expect(guests).toHaveLength(2);
    const { rows: events } = await db.query<{ event_id: string }>("select event_id from household_event_invites where household_id=$1", [id]);
    expect(events.length).toBeGreaterThan(0);
    const replyCount = async () => (await db.query<{ n: number }>(`select count(*)::int as n from guest_event_responses r
      join guests g on g.id=r.guest_id where g.household_id=$1`, [id])).rows[0].n;
    expect(await replyCount()).toBe(guests.length * events.length);
    const answers = events.map(({ event_id }) => ({ event_id, attending: "no" }));
    const payload = guestPayloadSchema.parse({
      complete: true,
      responses: guests.flatMap(({ id }) => answers.map((r) => ({ ...r, guest_id: id }))),
      new_plus_ones: [{ client_id: crypto.randomUUID(), first_name: "Morgan", last_name: "Test", responses: answers }],
    });
    const revision = async () => (await db.query<{ rsvp_revision: string }>(
      "select rsvp_revision from households where id=$1", [id],
    )).rows[0].rsvp_revision;
    type Result = { status: string; replayed: boolean; revision: string };
    const save = async (base: string, draft: unknown) => (await db.query<{ result: Result }>(
      "select submit_guest_rsvp($1,$2,$3,$4) as result", [weddingId, id, base, JSON.stringify(draft)],
    )).rows[0].result;
    const base = await revision();
    await expect(save(base, { complete: true, responses: [] })).rejects.toThrow(/incomplete_rsvp/);
    await expect(save(base, { ...payload, complete: false })).rejects.toThrow(/incomplete_rsvp/);
    expect(await revision()).toBe(base);
    const result = await save(base, payload);
    expect(result.revision).not.toEqual(base);
    expect(result).toMatchObject({ status: "declined", replayed: false });
    expect(await save(base, payload)).toEqual({ ...result, replayed: true });
    expect((await roster()).rows).toHaveLength(3);
    expect(await replyCount()).toBe(3 * events.length);
    await expect(save(base, { ...payload, complete: false })).rejects.toThrow(/rsvp_changed/);

    // An edit that leaves "declined" unchanged must still invalidate every old tab.
    await db.query("update guests set dietary_restrictions='test' where id=$1", [guest.id]);
    expect(await revision()).not.toBe(result.revision);
    await expect(save(result.revision, payload)).rejects.toThrow(/rsvp_changed/);
    await expect(save(base, payload)).rejects.toThrow(/rsvp_changed/);
    const afterEdit = await revision();
    await db.query("update guest_event_responses set responded_via='admin' where guest_id=$1", [guest.id]);
    expect(await revision()).not.toBe(afterEdit);

    // No visible options means no meal requirement. Re-enabling a menu must
    // not invalidate an eligible choice made before its dish was retired.
    await db.exec("update meal_options set is_active=false");
    const yes = {
      complete: true,
      responses: (await roster()).rows.flatMap(({ id }) => events.map(({ event_id }) => ({
        guest_id: id, event_id, attending: "yes",
      }))),
    };
    expect((await save(await revision(), yes)).status).toBe("completed");
    await db.exec("update meal_options set is_active=true where name in ('Chicken','Beef')");
    await expect(save(await revision(), yes)).rejects.toThrow(/incomplete_rsvp/);
    const meal = (await db.query<{ id: string }>("select id from meal_options where name='Chicken'")).rows[0].id;
    const selected = { ...yes, responses: yes.responses.map((r) => ({ ...r, meal_option_id: meal })) };
    expect((await save(await revision(), selected)).status).toBe("completed");
    await db.query("update meal_options set is_active=false where id=$1", [meal]);
    expect((await save(await revision(), selected)).status).toBe("completed");
  } finally {
    await db.close();
  }
}, 30_000);
