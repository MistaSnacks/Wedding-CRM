// Run from the repository root. See concurrency.md for the isolated dependencies.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } = require("node:fs");
const { resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const modules = resolve(process.argv[2], "node_modules");
const { Client } = require(modules + "/pg");
const bin = modules + "/@embedded-postgres/darwin-arm64/native/bin/";
const root = mkdtempSync("/tmp/guest-probe-");
const data = root + "/data";
const client = () => new Client({ host: root, port: 56432, user: "postgres", database: "postgres", ssl: false });
const a = client(), b = client();
const wedding = "11111111-1111-1111-1111-111111111111";
const household = "44444444-4444-4444-4444-444444444401";

// Hold A open until the server confirms it blocks B. B uses autocommit,
// so a rejected deferred constraint also reaches us as a failed query.
async function overlap(first, second, expectedError) {
  await a.query("begin");
  await a.query(...first);
  const result = b.query(...second).then(() => null, error => error.message);
  const deadline = Date.now() + 3000;
  while (!(await a.query("select pg_backend_pid()=any(pg_blocking_pids($1)) as waiting", [b.processID])).rows[0].waiting) {
    assert(Date.now() < deadline, "B never waited for A");
    await delay(5);
  }
  await a.query("commit");
  assert.equal(await result, expectedError ?? null);
}

async function probe() {
  await Promise.all([a.connect(), b.connect()]);
  for (const c of [a, b]) {
    const state = await c.query("select current_setting('server_version') as version, current_setting('transaction_isolation') as isolation, current_setting('listen_addresses') as network");
    assert.equal(state.rows[0].network, "");
    assert.equal(state.rows[0].isolation, "read committed");
    await c.query("set statement_timeout='10s'");
  }
  assert.notEqual(a.processID, b.processID);
  const [, setup] = readFileSync("lib/testing/database.ts", "utf8").match(/await db\.exec\(`([\s\S]*?)`\)/);
  await a.query(setup);
  const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();
  for (const file of files) await a.query(readFileSync("supabase/migrations/" + file, "utf8"));
  console.log("Migrations applied:", files.length);

  const owners = [randomUUID(), randomUUID()];
  for (const id of owners) {
    await a.query("insert into auth.users(id) values($1)", [id]);
    await a.query("insert into wedding_members(wedding_id,user_id,role) values($1,$2,'owner')", [wedding,id]);
  }
  const demote = id => ["select change_existing_role($1,$2,$2,'editor')", [wedding,id]];
  await overlap(demote(owners[0]), demote(owners[1]), "This wedding must keep at least one owner.");
  const kept = await a.query("select user_id from wedding_members where wedding_id=$1 and role='owner'", [wedding]);
  assert.deepEqual(kept.rows, [{user_id: owners[1]}]);
  console.log("PASS concurrent self-demotions preserved one owner");

  const targets = await a.query("select id,name,is_contingency,target_cents::int as previous from budget_categories where wedding_id=$1 order by id", [wedding]);
  const split = targets.rows.map(c => ({ ...c, target_cents:c.is_contingency ? 10000 : 0 }));
  await overlap(["update budget_categories set target_cents=1 where id=$1", [split[0].id]],
    ["select allocate_budget($1,10000,null,$2,'[]',null)", [wedding,JSON.stringify(split)]], "budget_changed");
  const totals = await a.query("select target_cents::int from budget_categories where wedding_id=$1 order by id", [wedding]);
  assert.deepEqual(totals.rows.map(t => t.target_cents), targets.rows.map((t,i) => i ? t.previous : 1));
  console.log("PASS concurrent category edit rejected a stale split");

  for (const early of [true, false]) {
    const message = randomUUID(), campaign = randomUUID(), event = randomUUID();
    await a.query("select record_campaign($1,$2,'invitation','email',null,'{}',null,jsonb_build_array(to_jsonb(h))) from households h where h.id=$3",
      [wedding,campaign,household]);
    const register = ["select finish_recipient($1,$2,$3,$4)", [wedding,campaign,household,message]];
    const callback = ["select record_email_callback($1,$2,'email.opened')", [event,message]];
    await overlap(...(early ? [callback,register] : [register,callback]));
    await b.query(...callback); // duplicate delivery
    const status = await a.query("select r.status, e.processed_at is not null as processed from communication_recipients r join email_webhook_events e on r.resend_message_id=e.message_id where e.id=$1", [event]);
    assert.deepEqual(status.rows, [{status:"opened",processed:true}]);
    console.log("PASS callback", early ? "first" : "second", "and replay retained opened");
  }

  const guests = await a.query("select id from guests where household_id=$1 order by id", [household]);
  assert.equal(guests.rowCount, 2);
  await a.query("update weddings set rsvp_deadline=null where id=$1", [wedding]);
  const revision = (await a.query("select rsvp_revision from households where id=$1", [household])).rows[0].rsvp_revision;
  const events = await a.query("select event_id from household_event_invites i join events e on i.event_id=e.id where i.household_id=$1 and e.rsvp_enabled", [household]);
  const responses = guests.rows.flatMap(g => events.rows.map(e => ({ ...e, guest_id:g.id, attending:"no" })));
  const save = note => ["select submit_guest_rsvp($1,$2,$3,$4) as result", [wedding,household,revision,{
    complete:true, responses, guest_fields:[{ guest_id:guests.rows[0].id, dietary_restrictions:note }],
  }]];
  await overlap(save("first"), save("second"), "rsvp_changed");
  assert.equal((await b.query(...save("first"))).rows[0].result.replayed, true);
  assert.equal((await a.query("select dietary_restrictions from guests where id=$1", [guests.rows[0].id])).rows[0].dietary_restrictions, "first");
  console.log("PASS concurrent RSVP retained the first note and allowed the exact retry");

  const remove = i => ["delete from guests where id=$1", [guests.rows[i].id]];
  await overlap(remove(0), remove(1), "last_guest");
  const remaining = await a.query("select id from guests where household_id=$1", [household]);
  assert.deepEqual(remaining.rows, [guests.rows[1]]);
  console.log("PASS concurrent removals preserved one guest");
}

async function main() {
  const run = (cmd, ...args) => execFileSync(bin + cmd, ["-D",data,...args], { stdio: "pipe" });
  try {
    run("initdb","-U","postgres","--no-locale","-E","UTF8","--auth-local=trust","--auth-host=reject","--no-sync");
    run("pg_ctl","-l",root + "/server.log","-o","-h '' -k " + root + " -p 56432","-w","start");
    await probe();
  } finally {
    await Promise.allSettled([a.end(), b.end()]);
    if (existsSync(data + "/postmaster.pid")) run("pg_ctl","-m","fast","-w","stop");
    rmSync(root, { recursive:true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
