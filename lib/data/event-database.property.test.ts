import fc from "fast-check";
import { expect, it } from "vitest";
import { createTestDatabase } from "@/lib/testing/database";
import { deletionImpact, type EventResponseFact } from "@/lib/testing/event-impact";
import { deletionSentence } from "@/components/admin/events/DeleteEventButton";
import type { DeletionImpact } from "./event-rules";

const wedding = "11111111-1111-1111-1111-111111111111";

it("keeps scope changes, edits, invitations and guarded deletion consistent", async () => {
  const db = await createTestDatabase();
  try {
    const save = async (id: string | null, everyone: boolean, name?: string, revision: number | null = null) => {
      const fields = name ? JSON.stringify({ name, venue_name: "Hall", rsvp_enabled: true }) : null;
      const { rows } = await db.query<{ event: { id: string; openInvites: boolean } }>(
        "select save_event($1,$2,$3,$4,$5,null) as event",
        [wedding, id, everyone ? "all" : "invited_only", fields, revision],
      );
      return rows[0].event;
    };
    const { rows: families } = await db.query<{ id: string }>(
      "select id from households where wedding_id=$1 and archived_at is null order by id", [wedding]);
    const all = families.map((h) => h.id);
    const impact = async (id: string) => (await db.query<{ impact: DeletionImpact }>(
      "select event_deletion_impact($1,$2) as impact", [wedding, id])).rows[0].impact;
    const remove = (id: string, name: string, review: DeletionImpact) =>
      db.query("select delete_event($1,$2,$3,null,$4)", [wedding, id, name, JSON.stringify(review)]);
    const invited = async (id: string) => (await db.query<{ household_id: string }>(
      "select household_id from household_event_invites where event_id=$1 order by household_id", [id],
    )).rows.map((r) => r.household_id);
    const edit = fc.constantFrom("all", "pick", "exclude", "restore");
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.array(edit, { minLength: 2, maxLength: 9 }),
      async (everyone, changes) => {
        const { id, openInvites } = await save(null, everyone, "Lunch");
        expect(openInvites).toBe(!everyone);
        const expected = new Set(everyone ? all : []);
        let revision = 0;
        expect(await invited(id)).toEqual([...expected]);
        for (const change of changes) {
          if (change === "all" || change === "pick") {
            const next = change === "all";
            await save(id, next);
            if (everyone !== next) revision++;
            if (!everyone && next) all.forEach((h) => expected.add(h));
            everyone = next;
          } else {
            const add = change === "restore";
            await db.query("select apply_event_invite_delta($1,$2,$3,$4,null)",
              [wedding, id, add ? [all[0]] : [], add ? [] : [all[0]]]);
            if (add) expected.add(all[0]);
            else expected.delete(all[0]);
          }
          expect(await invited(id)).toEqual([...expected].sort());
        }

        await save(id, everyone, "Brunch", revision);
        expect(await invited(id)).toEqual([...expected].sort());
        await expect(save(id, !everyone, "Stale", revision)).rejects.toThrow(/changed this event/);
        await save(id, false);
        await save(id, true);
        expect(await invited(id)).toEqual(all);
        expect((await db.query("select name, venue_name from events where id=$1", [id])).rows)
          .toEqual([{ name: "Brunch", venue_name: "Hall" }]);

        // An answer arrives after the dialog opens. A blank or stale name
        // must not delete that answer, even once the invitation is gone.
        const before = await impact(id);
        expect(before.requiresConfirmation).toBe(false);
        await db.query("update guest_event_responses set attending='no' where event_id=$1", [id]);
        await expect(remove(id, "Brunch", before)).rejects.toThrow(/changed/);
        await db.query("delete from household_event_invites where event_id=$1", [id]);
        const after = await impact(id);
        const { rows: responses } = await db.query<EventResponseFact>(`select r.*,g.household_id
          from guest_event_responses r join guests g on g.id=r.guest_id where r.wedding_id=$1`, [wedding]);
        expect(after).toMatchObject(deletionImpact(id, [], responses));
        await expect(remove(id, "", after)).rejects.toThrow(/Confirm/);
        await expect(remove(id, "Lunch", after)).rejects.toThrow(/Confirm/);
        await remove(id, "Brunch", after);
        expect((await db.query("select id from events where id=$1", [id])).rows).toEqual([]);
      }), { numRuns: 8, seed: 2900 });
    // No guest replied. Each other kind of data must still trigger the
    // name check. The warning must identify every row the cascade removes.
    for (const kind of ["tables", "questions", "dishes", "budgetLinks", "empty"]) {
      const { id } = await save(null, true, "Party");
      const before = await impact(id);
      if (kind === "tables") {
        await db.query("insert into seating_tables(wedding_id,event_id,name) values($1,$2,'One')", [wedding,id]);
      } else if (kind === "questions") {
        await db.query(`with q as (
          insert into rsvp_questions(wedding_id,event_id,label,type,is_active)
          values($1,$2,'{}','boolean',false) returning id)
          insert into rsvp_answers(wedding_id,question_id,household_id,value)
          select $1,q.id,$3,'true' from q`, [wedding,id,all[0]]);
      } else if (kind === "dishes") {
        await db.query("insert into meal_options(wedding_id,event_id,name) values($1,$2,'Test')", [wedding,id]);
      } else if (kind === "budgetLinks") {
        await db.query(`with cat as (
          insert into budget_categories(wedding_id,name,slug) values($1,'Test','test') returning id), item as (
          insert into budget_items(wedding_id,category_id,name) select $1,id,'Food' from cat returning id)
          insert into budget_headcount_links(wedding_id,event_id,item_id,unit_price_cents)
          select $1,$2,id,5 from item`, [wedding,id]);
      }
      const after = await impact(id);
      expect(after).toMatchObject({ replied: 0, mealsChosen: 0, requiresConfirmation: kind !== "empty" });
      if (kind !== "empty") {
        expect(after).toMatchObject({ [kind]: 1 });
        const text = deletionSentence("Party", after);
        if (kind === "tables") expect(text).toContain("1 seating table");
        if (kind === "questions") expect(text).toMatch(/1 RSVP question.*1 RSVP answer/);
        await expect(remove(id, "Party", before)).rejects.toThrow(/changed/);
        await expect(remove(id, "", after)).rejects.toThrow(/Confirm/);
        expect(await impact(id)).toEqual(after);
      }
      if (kind === "tables") {
        await db.query("update guest_event_responses set attending='yes' where event_id=$1", [id]);
        await db.query(`insert into seat_assignments(wedding_id,event_id,guest_id,table_id)
          select r.wedding_id,r.event_id,r.guest_id,t.id from guest_event_responses r
          join seating_tables t on t.event_id=r.event_id where r.event_id=$1 limit 1`, [id]);
        await expect(remove(id, "Party", after)).rejects.toThrow(/changed/);
        expect(deletionSentence("Party", await impact(id))).toMatch(/1 seating table.*1 seat assignment/);
      }
      await remove(id, kind === "empty" ? "" : "Party", await impact(id));
    }
    const { rows } = await db.query(`select proname from pg_proc where proname in ('save_event','delete_event','event_deletion_impact')
      and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE')
      or not has_function_privilege('service_role',oid,'EXECUTE'))`);
    expect(rows).toEqual([]);
  } finally {
    await db.close();
  }
}, 30_000);
