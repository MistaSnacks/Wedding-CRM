// Run with node --experimental-strip-types scripts/benchmark-sheet.mjs
import assert from "node:assert/strict";
import { autoMatchByEmail, scoreCandidates } from "../lib/sync/match.ts";

// 769ec8e: runSync calculated fuzzy scores, then classify did a linear email
// search. Only the auto_email decisions left this step.
function baseline(pool, rows) {
  return rows.map(row => {
    scoreCandidates(row, pool);
    const email = row.email.trim().toLowerCase();
    const identity = email && pool.find(c => c.householdEmail?.trim().toLowerCase() === email);
    return identity ? {
      bucket: "auto_email", householdId: identity.householdId,
      reason: `${email} already belongs to ${identity.householdName}`,
    } : null;
  });
}

function indexed(pool, rows) {
  const match = autoMatchByEmail(pool);
  return rows.map(row => match(row.email));
}

function median(fn, iterations) {
  const ms = Array.from({ length: 7 }, () => {
    const start = performance.now();
    for (let n = 0; n < iterations; n++) fn();
    return (performance.now() - start) / iterations;
  });
  return ms.sort((a, b) => a - b)[3];
}

for (const [guestCount, rowCount] of [[250, 72], [1000, 250]]) {
  const pool = Array.from({ length: guestCount }, (_, i) => ({
    guestId: String(i), householdId: String(i >> 1), householdName: `House ${i >> 1}`,
    householdEmail: `email${i >> 1}@example.org`, firstName: `Given${i}`, lastName: `Family ${i >> 1}`,
  }));
  const rows = Array.from({ length: rowCount }, (_, i) => ({
    first: `Given${i}`, last: `Family ${i >> 1}`,
    email: i % 3 === 0 ? ` EMAIL${i >> 1}@example.org ` : i % 3 === 1 ? "unknown@example.org" : "",
  }));
  assert.deepEqual(indexed(pool, rows), baseline(pool, rows));
  const before = median(() => baseline(pool, rows), 1);
  const after = median(() => indexed(pool, rows), 100);
  console.log({ guestCount, rowCount, beforeMs: before, afterMs: after, speedup: before / after });
}
