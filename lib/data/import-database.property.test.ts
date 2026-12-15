import fc from "fast-check";
import { expect, it } from "vitest";
import { createTestDatabase } from "@/lib/testing/database";

it("imports exactly the invited replies and eligible meals once, or rolls back the whole run", async () => {
  const db = await createTestDatabase();
  try {
    const id = async (sql: string, args: unknown[]) =>
      (await db.query<{ id: string }>(sql + " returning id", args)).rows[0].id;
    const wedding = await id("insert into weddings(slug,couple_names) values('csv','Test')", []);
    const event = (name: string, scope: string) => id(
      "insert into events(wedding_id,name,visibility) values($1,$2,$3)", [wedding, name, scope]);
    const all = await event("Dinner", "all");
    const curated = await event("Party", "invited_only");
    const meal = (name: string, active: boolean, kids: boolean) => id(
      "insert into meal_options(wedding_id,event_id,name,is_active,is_kids_meal) values($1,$2,$3,$4,$5)",
      [wedding, all, name, active, kids]);
    const normal = await meal("Rice", true, false);
    const child = await meal("Small", true, true);
    const hidden = await meal("Old", false, false);
    const newRun = (key: string) => id(
      "insert into imports(wedding_id,status,filename,source_fingerprint) values($1,'validated','csv',$2)", [wedding, key]);
    const commit = async (run: string, inputs: unknown[]) => (await db.query<{ counts: unknown }>(
      "select import_households($1,$2,$3) as counts", [wedding, run, JSON.stringify(inputs)])).rows[0].counts;
    const answer = fc.constantFrom("yes", "no", "pending");
    const choice = fc.constantFrom(normal, child, hidden, null);
    await fc.assert(fc.asyncProperty(answer, answer, choice, fc.boolean(), fc.boolean(), fc.boolean(),
      async (dinner, party, dish, adult, excludeDinner, excludeParty) => {
        const key = crypto.randomUUID();
        const run = await newRun(key);
        const guest = {
          firstName: "Taylor", lastName: "Test", ageType: adult ? "adult" : "child", mealOptionId: dish,
          attendingByEventId: { [all]: dinner, [curated]: party },
        };
        const input = {
          displayName: "Family", inviteCode: key, accessToken: key, maxPartySize: 1, plusOneSlots: 0,
          guests: [guest], notInvitedEventIds: [...(excludeDinner ? [all] : []), ...(excludeParty ? [curated] : [])],
        };
        const count = async () => (await db.query("select id from households where access_token=$1", [key])).rows.length;
        const state = async () => (await db.query("select status,stats from imports where id=$1", [run])).rows[0];
        const second = { ...input, inviteCode: key + "2", accessToken: key + "2" };
        const invalid = [
          [{ displayName: null }, /row 2.*display_name/],
          [{ guests: [] }, /row 2.*last_guest/],
          [{ guests: [guest, guest] }, /row 2.*over_party_size/],
          [{ guests: [{ ...guest, origin: "plus_one" }] }, /row 2.*no_plus_one_slot/],
        ] as const;
        for (const [bad, error] of invalid) {
          await expect(commit(run, [input, { ...second, ...bad }])).rejects.toThrow(error);
        }
        expect(await count()).toBe(0);
        expect(await state()).toEqual({ status: "validated", stats: null });
        const counts = { households: 1, guests: 1 };
        expect(await commit(run, [input])).toEqual(counts);
        await expect(commit(run, [input])).rejects.toThrow(/committable state/);
        await expect(commit(await newRun(key), [input])).rejects.toThrow(/imports_committed_fingerprint/);
        expect(await count()).toBe(1);
        expect(await state()).toEqual({ status: "committed", stats: counts });

        const expected = [];
        const dinnerMeal = dinner !== "no" && (dish === normal || (dish === child && !adult)) ? dish : null;
        if (!excludeDinner) expected.push({ event_id: all, attending: dinner, meal_option_id: dinnerMeal });
        if (!excludeParty && party !== "pending") expected.push({ event_id: curated, attending: party, meal_option_id: null });
        const { rows } = await db.query(`select r.event_id, r.attending, r.meal_option_id from households h
          join guests g on g.household_id=h.id join guest_event_responses r on r.guest_id=g.id
          where h.access_token=$1`, [key]);
        expect(rows).toHaveLength(expected.length);
        expect(rows).toEqual(expect.arrayContaining(expected));
        const { rows: grants } = await db.query(`select event_id from household_event_invites i
          join households h on h.id=i.household_id where h.access_token=$1`, [key]);
        expect(grants).toHaveLength(expected.length);
        expect(grants).toEqual(expect.arrayContaining(expected.map(({ event_id }) => ({ event_id }))));
        const complete = expected.every((r) => r.attending !== "pending" &&
          (r.event_id !== all || r.attending !== "yes" || r.meal_option_id));
        const status = expected.every((r) => r.attending === "pending") ? "pending"
          : expected.every((r) => r.attending === "no") ? "declined" : complete ? "completed" : "started";
        expect((await db.query("select rsvp_status from households where access_token=$1", [key])).rows)
          .toEqual([{ rsvp_status: status }]);
      }), { numRuns: 36, seed: 2800, examples: [
        ["yes", "yes", normal, true, false, false],
        ["yes", "pending", hidden, true, false, false],
        ["yes", "no", child, true, false, false],
        ["yes", "yes", child, false, false, false],
      ] });

    // A chosen dish may narrow back to its original event, never to a
    // different event. Both transitions must preserve the original choice.
    const move = (eventId: string | null) => db.query(
      "select manage_meal_option($1,$2,'Rice',$3,false,false)", [wedding, normal, eventId]);
    await move(null);
    await expect(move(curated)).rejects.toThrow(/another event/);
    await move(all);
    expect((await db.query("select distinct event_id from guest_event_responses where meal_option_id=$1", [normal])).rows)
      .toEqual([{ event_id: all }]);
  } finally {
    await db.close();
  }
}, 30_000);
