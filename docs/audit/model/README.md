# Two races with two writers

Both safety rules fail at `769ec8e`. The guarded model preserves both rules in all 19 reachable states.
Each run checked 27 steps. The model uses two independent starting states.

## Shortest counterexamples

| Step | Last owner | Late delivery |
| --- | --- | --- |
| 0 | A and B are owners. | The provider accepted one email. |
| 1 | A reads two owners. | The delivery handler reads `sent`. |
| 2 | B reads two owners. | The open handler reads `sent`. |
| 3 | A demotes A. | The open handler writes `opened`. |
| 4 | B demotes B. No owner remains. | The delivery handler writes `delivered`. The record loses the open. |

Run `node docs/audit/model/replay.mjs` from the repository root with the original commit available.
It calls the original functions with a controlled database adapter. Both failures reproduce without a network connection.

## Before the change

```mermaid
stateDiagram-v2
  state "Legend" as legend {
    lg0: Breaks KeepOpen or KeepOwner
    lg1: Path to the KeepOpen or KeepOwner bug
  }
  class lg0 breaks
  class lg1 bugPath
  s0: Sent
  s1: Two owners
  s2: One event ready
  s3: One edit ready
  s4: Delivered
  s5: One owner
  s6: Opened
  s7: Both events ready
  s8: Both edits ready
  s9: One owner, one edit left
  s10: Opened, delivery pending
  s11: Open lost
  s12: No owner
  [*] --> s0
  [*] --> s1
  s0 --> s2: check status
  s1 --> s3: check owner count
  s2 --> s4: record delivery
  s2 --> s7: check status
  s2 --> s6: record open
  s3 --> s5: demote one owner
  s3 --> s8: check owner count
  s7 --> s4: record delivery
  s7 --> s10: record open
  s8 --> s9: demote one owner
  s4 --> s6: record open
  s9 --> s12: demote one owner
  s10 --> s11: record delivery
  classDef breaks fill:#ffecee,stroke:#e72e3b,stroke-width:2.5px,color:#cd2834
  class s0 bugPath
  class s1 bugPath
  class s2 bugPath
  class s3 bugPath
  class s7 bugPath
  class s8 bugPath
  class s9 bugPath
  class s10 bugPath
  class s11 breaks
  class s11 bugPath
  class s12 breaks
  class s12 bugPath
```

The chart shows 13 states and 13 arrows. The view groups actions that leave the same visible state.

## After the change

```mermaid
stateDiagram-v2
  s0: Sent
  s1: Two owners
  s2: One event ready
  s3: One edit ready
  s4: Delivered
  s5: One owner
  s6: Opened
  s7: Both events ready
  s8: Both edits ready
  s9: One owner, one edit left
  s10: Opened, delivery pending
  [*] --> s0
  [*] --> s1
  s0 --> s2: check status
  s1 --> s3: check owner count
  s2 --> s4: record delivery
  s2 --> s7: check status
  s2 --> s6: record open
  s3 --> s5: demote one owner
  s3 --> s8: check owner count
  s7 --> s4: record delivery
  s7 --> s10: record open
  s8 --> s9: demote one owner
  s4 --> s6: record open
  s9 --> s5: refuse last demotion
  s10 --> s6: ignore older event
```

The chart shows 11 states and 13 arrows. Both charts omit seven steps that stay in the same visible state.
The model retains all steps. The chart merges paths when the remaining write has the same visible result.

The database locks the wedding before it checks the last owner.
The callback checks the old status in the same SQL statement that advances it.
`KeepOwner`, `KeepOpen`, `KeepDelivery` and `NoDeadlock` pass.
Terminal states allow a step that changes nothing.

## Proof boundary

- The [model](Transitions.tla) covers two self-demotions or one open and one delivery. Each writer reads and writes once.
- The model treats the guarded write as atomic. It does not model a PostgreSQL lock manager.
- The proof excludes retries, more writers, network failures, direct database changes and process crashes.
- The [database tests](../../../lib/data/database.property.test.ts) check the SQL rules with generated input. They also cover bounce and complaint events.
- A model check cannot prove every implementation invariant. The diagrams project hidden writer identities onto the same label.

## Reproduce the charts

Use the `pstack:statechart` runner with its pinned TLC tools, Java 21 and Node.js 22.22 or later.
Set `TLA2TOOLS` and `JAVA` to the local JAR and Java executable.
Start in this directory.

```sh
runner="$HOME/.codex/plugins/cache/pstack-claude/pstack/0.9.188/skills/statechart/scripts/statechart"
out="$(mktemp -d)"
for case_name in Before After; do
  "$runner" Transitions.tla --config "$case_name.cfg" --view view.mjs --out "$out/$case_name"
done
```

The first run reports the two expected violations. The second run checks the guards.
