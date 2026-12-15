import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestDatabase } from "@/lib/testing/database";

const wedding = "11111111-1111-1111-1111-111111111111";
const house = "44444444-4444-4444-4444-444444444401";
const event = "22222222-2222-2222-2222-222222222201";
let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => { db = await createTestDatabase(); }, 30000);
afterAll(async () => { await db?.close(); });

async function scalar<T = string>(sql: string, params: unknown[] = []) {
  const { rows } = await db.query<Record<string, T>>(sql, params);
  return Object.values(rows[0])[0];
}

it("only grants sensitive RPCs to the server among Supabase API roles", async () => {
  const names = ["submit_rsvp", "submit_guest_rsvp", "submit_admin_reply", "manage_wedding_member", "change_existing_role",
    "import_households", "commit_reviewed_import", "assign_seating_group", "guest_table_info",
    "save_event", "decide_sheet_row", "split_budget_line", "allocate_budget", "campaign_eligible",
    "reminder_candidates", "reminder_count", "record_campaign", "record_email_callback", "finish_recipient"];
  const { rows } = await db.query<{ name: string; safe: boolean }>(`
    select proname as name, has_function_privilege('service_role',oid,'execute')
      and not has_function_privilege('anon',oid,'execute')
      and not has_function_privilege('authenticated',oid,'execute') as safe
    from pg_proc where pronamespace='public'::regnamespace and proname=any($1)`, [names]);
  expect(new Set(rows.map(r => r.name))).toEqual(new Set(names));
  expect(rows.filter(r => !r.safe)).toEqual([]);
});

it("preserves the last owner in either commit order and rejects stale role edits", async () => {
  for (const role of ["editor", "viewer"]) {
    const w = randomUUID(), a = randomUUID(), b = randomUUID();
    await db.query("insert into weddings(id,slug,couple_names) values($1,$2,'Pair')", [w, w]);
    await db.query("insert into auth.users(id) values($1),($2)", [a, b]);
    await db.query("insert into wedding_members(wedding_id,user_id,role) values($1,$2,'owner'),($1,$3,'owner')", [w,a,b]);
    const change = (actor: string, member: string) => scalar("select change_existing_role($1,$2,$3,$4)", [w,actor,member,role]);
    await change(a,a);
    await expect(change(b,b)).rejects.toThrow(/at least one owner/);
    await expect(change(a,b)).rejects.toThrow(/Only an owner/);
    await scalar("select manage_wedding_member($1,$2,null,$3,true)", [w,a,b]);
    await expect(change(b,a)).rejects.toThrow(/no longer/);
    expect(await scalar("select user_id from wedding_members where wedding_id=$1 and role='owner'", [w])).toBe(b);
  }
});

it("conserves cents under retries and rejects a retry after the contract changes", async () => {
  const cat = await scalar("insert into budget_categories(wedding_id,name,slug) values($1,'Example','test-split') returning id", [wedding]);
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 1e7 }), fc.integer({ min: 1, max: 1e7 }), async (deposit, due) => {
    const id = await scalar("insert into budget_items(wedding_id,category_id,name) values($1,$2,'Example') returning id", [wedding,cat]);
    const split = () => scalar("select split_budget_line($1,$2,$3,$4,null,null,null)", [wedding,id,deposit + due,deposit]);
    await split();
    await split();
    const { rows } = await db.query(`select contracted_cents::int as total, sum(amount_cents)::int as payments, count(*)::int as n
      from budget_items i join budget_payments p on i.id=p.budget_item_id where i.id=$1 group by i.id`, [id]);
    expect(rows).toEqual([{ total: deposit + due, payments: deposit + due, n: 2 }]);
    await db.query("update budget_items set contracted_cents=0 where id=$1", [id]);
    await expect(split()).rejects.toThrow(/contract changed/);
    expect(await scalar("select contracted_cents::int from budget_items where id=$1", [id])).toBe(0);
  }), { numRuns: 15 });
});

it("never leaves half a group seated and only publishes live guests within one wedding", async () => {
  const { rows } = await db.query<{ id: string }>("select id from guests where household_id=$1 order by id", [house]);
  const [a,b] = rows.map(r => r.id);
  const table = await scalar("insert into seating_tables(wedding_id,event_id,name,capacity) values($1,$2,'A',2) returning id", [wedding,event]);
  const assign = (ids: string[]) => scalar("select assign_seating_group($1,$2,$3,$4)", [wedding,event,table,ids]);
  const info = (id: string, w = wedding) => scalar<{ mates: unknown[] }>("select guest_table_info($1,$2,$3)", [w,id,event]);
  await db.query("update guest_event_responses set attending='yes' where event_id=$1 and guest_id=any($2)", [event,[a,b]]);
  await expect(assign([a,randomUUID()])).rejects.toThrow();
  expect(await scalar("select count(*)::int from seat_assignments where table_id=$1", [table])).toBe(0);
  await assign([a,b]);
  expect(await info(a)).toBeNull();
  await scalar("select publish_seating($1,$2,true)", [wedding,event]);
  expect((await info(a)).mates).toHaveLength(1);
  expect(await info(a,randomUUID())).toBeNull();
  await db.query("update guest_event_responses set attending='no' where guest_id=$1 and event_id=$2", [b,event]);
  expect((await info(a)).mates).toEqual([]);
  expect(await info(b)).toBeNull();
  await db.query("delete from household_event_invites where household_id=$1 and event_id=$2", [house,event]);
  expect(await info(a)).toBeNull();
});

it("makes the reviewed campaign indivisible and replays signed events in any order", async () => {
  await db.query("update households set email='audit@example.test' where id=$1", [house]);
  const audience = async () => scalar("select jsonb_agg(to_jsonb(h)) from campaign_eligible($1) h where id=$2", [wedding,house]);
  const data = await audience();
  expect(data).toHaveLength(1);
  const create = (id: string, rows: unknown = data) => scalar(
    "select record_campaign($1,$2,'invitation','email',null,null,null,$3)", [wedding,id,JSON.stringify(rows)]);
  const bad = randomUUID();
  await expect(create(bad,[...data,{ id: randomUUID() }])).rejects.toThrow(/Recipients changed/);
  expect(await scalar("select count(*)::int from communications where id=$1", [bad])).toBe(0);
  const events = ["sent","delivered","opened","bounced","complained"] as const;
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...events), { minLength: 1, maxLength: 8 }), fc.nat(8),
    async (order, cut) => {
      const id = randomUUID(), message = randomUUID();
      await create(id);
      await expect(create(id)).rejects.toThrow(/duplicate key/);
      const finish = (w: string) => scalar("select finish_recipient($1,$2,$3,$4)", [w,id,house,message]);
      await expect(finish(randomUUID())).rejects.toThrow(/No queued/);
      const fire = async (status: string) => {
        const eventId = randomUUID();
        for (let copy=0; copy<2; copy++) {
          await scalar("select record_email_callback($1,$2,$3)", [eventId,message,"email."+status]);
        }
      };
      for (const status of order.slice(0,cut)) await fire(status);
      await finish(wedding);
      for (const status of order.slice(cut)) await fire(status);
      const latest = events[Math.max(...order.map(s => events.indexOf(s)))];
      expect(await scalar("select status from communication_recipients where communication_id=$1", [id]))
        .toBe(latest === "complained" ? "failed" : latest);
      expect(await scalar("select count(*)::int from email_webhook_events where message_id=$1 and processed_at is null", [message])).toBe(0);
      if (latest === "complained" || latest === "bounced") {
        expect(await audience()).toBeNull();
        await db.query("delete from email_suppressions where wedding_id=$1", [wedding]);
      }
    }), { numRuns: 20 });
  await db.query("update events set rsvp_enabled=false where wedding_id=$1", [wedding]);
  expect(await audience()).toBeNull();
  await expect(create(randomUUID())).rejects.toThrow(/Recipients changed/);
}, 20000);

it("applies an opt-out to pending replies, blocks stale decisions and preserves newer replies on undo", async () => {
  await db.query("update events set rsvp_enabled=true where wedding_id=$1", [wedding]);
  const id = await scalar("select id from households where id<>$1 and wedding_id=$2 order by id limit 1", [house,wedding]);
  await db.query("update households set email='sheet@example.test' where id=$1", [id]);
  const raw = { Email: "sheet@example.test", Notes: "Opt Out" };
  const row = JSON.stringify([{ rowKey: "decision", raw }]);
  expect(await scalar("select ingest_sheet_rows($1,$2)", [wedding,row])).toBe(1);
  expect(await scalar("select ingest_sheet_rows($1,$2)", [wedding,row])).toBe(0);
  const status = () => scalar("select rsvp_status from households where id=$1", [id]);
  const version = () => scalar("select resolved_at::text from sheet_submissions where row_key='decision'");
  const decide = (action: string, v: string | null = null) => scalar(
    "select decide_sheet_row($1,id,$2,$3,$4,$5,null,null,$6) from sheet_submissions where row_key='decision'",
    [wedding,v,id,action,JSON.stringify({ rsvp_status: { from: "pending", to: "declined" } }),JSON.stringify(raw)]);
  expect(await decide("auto")).toBe(true);
  expect(await decide("auto")).toBe(false);
  await scalar("select recompute_rsvp_status($1,array[$2::uuid])", [wedding,id]);
  expect(await status()).toBe("declined");
  const first = await version();
  expect(await decide("undo", first)).toBe(true);
  expect(await status()).toBe("pending");
  expect(await decide("auto", await version())).toBe(false);
  expect(await decide("match", await version())).toBe(true);
  expect(await decide("undo", first)).toBe(false);
  await db.query(`update guest_event_responses set responded_via='guest' where guest_id in
    (select id from guests where household_id=$1)`, [id]);
  await expect(decide("undo", await version())).rejects.toThrow(/guest reply changed/);
  expect(await status()).toBe("declined");
});

it("keeps retired questions out of the default wedding", async () => {
  expect(await scalar("select count(*)::int from rsvp_questions where wedding_id=$1 and is_active", [wedding])).toBe(0);
});

it("keeps changes from admin forms separate and rejects an old tab even when the reply status stays the same", async () => {
  const id = await scalar("select id from households where wedding_id=$1 order by id desc limit 1", [wedding]);
  const { guest_id, event_id } = (await db.query<{ guest_id: string; event_id: string }>(
    "select g.id as guest_id,i.event_id from guests g join household_event_invites i using(household_id) where g.household_id=$1 limit 1",
    [id])).rows[0];
  const version = async () => (await db.query<{ contact_revision: string; rsvp_revision: string }>(
    "select contact_revision,rsvp_revision from households where id=$1", [id])).rows[0];
  const update = (base: string, attending: string) => scalar("select submit_admin_reply($1,$2,$3,$4,null)",
    [wedding,id,base,JSON.stringify({ guest_id, event_id, attending })]);
  const before = await version();
  await update(before.rsvp_revision, "no");
  const after = await version();
  expect(after.contact_revision).toBe(before.contact_revision);
  expect(after.rsvp_revision).not.toBe(before.rsvp_revision);
  await expect(update(before.rsvp_revision,"yes")).rejects.toThrow(/rsvp_changed/);
  const save = (notes: string) => db.query("update households set internal_notes=$1 where id=$2 and contact_revision=$3 returning id",
    [notes, id, before.contact_revision]);
  expect((await save("first edit")).rows).toHaveLength(1);
  expect((await save("older tab")).rows).toHaveLength(0);
  expect((await version()).rsvp_revision).toBe(after.rsvp_revision);
  await db.query("update households set max_party_size=max_party_size+1 where id=$1", [id]);
  await expect(update(after.rsvp_revision,"pending")).rejects.toThrow(/rsvp_changed/);
});

it("prevents two different reviews from sending the same seven-day reminder", async () => {
  await db.query("update events set rsvp_enabled=true where wedding_id=$1", [wedding]);
  await db.query("update households set rsvp_status='pending',email='due@example.test' where id=$1", [house]);
  const targets = await scalar("select jsonb_agg(to_jsonb(h)) from reminder_candidates($1) h where id=$2", [wedding,house]);
  expect(targets).toHaveLength(1);
  const count = () => scalar<number>("select reminder_count($1)", [wedding]);
  const queue = () => scalar("select record_campaign($1,$2,'reminder','email',null,$3,null,$4)",
    [wedding,randomUUID(),JSON.stringify({ audience: "not_responded" }),JSON.stringify(targets)]);
  const start = await count();
  const campaign = await queue();
  expect(await count()).toBe(start - 1);
  await expect(queue()).rejects.toThrow(/Recipients changed/);
  await scalar("select finish_recipient($1,$2,$3,null)", [wedding,campaign,house]);
  expect(await count()).toBe(start);
});
