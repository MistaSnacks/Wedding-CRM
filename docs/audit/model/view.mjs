export const title="Two overlapping changes";
export function state(v) {
  if (v.path === "team") {
    const n = v.owners.length;
    if (!n) return "No owner";
    if (n === 1) return v.readers.length ? "One owner, one edit left" : "One owner";
    return ["Two owners", "One edit ready","Both edits ready"][v.readers.length];
  }
  if (v.status === 2) return v.readers.length ? "Opened, delivery pending" : "Opened";
  if (v.status === 1) return v.done.length === 2 ? "Open lost" : "Delivered";
  return ["Sent", "One event ready", "Both events ready"][v.readers.length];
}
export function step(action, before, after) {
  const read = action.startsWith("Read");
  if (before.path === "team") return read ? "check owner count" :
    after.owners.length < before.owners.length ? "demote one owner" : "refuse last demotion";
  if (read) return "check status";
  if (before.status === after.status) return "ignore older event";
  return after.status === 1 ? "record delivery" : "record open";
}
