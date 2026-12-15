// Exercise the original code with snapshot reads and deterministic write order.
// No network, credentials or current application modules are needed.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import ts from "typescript";

function baseline(file) {
  const source = execFileSync("git", ["show", "769ec8e:lib/data/" + file + ".ts"], { encoding: "utf8" });
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const local = (module) => {
    assert.equal(module, "./activity");
    return { log: async () => {} };
  };
  new Function("exports", "require", js)(exports, local);
  return exports;
}

function snapshot(rows) {
  const trace = [];
  const db = { from() {
    let patch, count;
    const filters = [];
    return {
      select(_, options) { count = options?.head; return this; },
      update(values) { patch = values; return this; },
      eq(key, value) { filters.push(row => row[key] === value); return this; },
      maybeSingle() { return this; },
      then(finish) {
        const matched = rows.filter(r => filters.every(f => f(r)));
        if (patch) {
          trace.push(patch.status ?? patch.role);
          for (const row of matched) Object.assign(row, patch);
        } else if (count || matched[0]?.status) trace.push(count ? matched.length : matched[0].status);
        finish({ data: { ...matched[0] }, count: matched.length, error: null });
      },
    };
  } };
  return { scope: { db, weddingId: "w" }, trace };
}

const members = ["A", "B"].map(user_id => ({ user_id, wedding_id: "w", role: "owner" }));
const team = snapshot(members);
const { setRole } = baseline("members");
await Promise.all(members.map(m => setRole(team.scope, { userId: m.user_id, role: "viewer", actorId: m.user_id })));
assert.deepEqual(team.trace, [2, 2, "viewer", "viewer"]);
assert(!members.some(m => m.role === "owner"));
console.log("KeepOwner", team.trace, "no owner");

const recipient = { id: "r", wedding_id: "w", resend_message_id: "m", status: "sent" };
const delivery = snapshot([recipient]);
const { markByMessageId } = baseline("comms");
await Promise.all(["opened", "delivered"].map(s => markByMessageId(delivery.scope, "m", s)));
assert.deepEqual(delivery.trace, ["sent", "sent", "opened", "delivered"]);
assert.equal(recipient.status, "delivered");
console.log("KeepOpen", delivery.trace, "open lost");
