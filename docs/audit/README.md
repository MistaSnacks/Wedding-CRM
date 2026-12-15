# Guest CRM audit, 14 December 2026

**Hold invitations that lack guests.** The reproduction used three enabled invitations and zero guest records. The old form let an empty list reach Review. Back returned to the same empty list.

A household label cannot establish who should receive a place. Check the roster against the original guest list before mailing.

[Open the state map](../ste-map/states.html) and select **Blank review**. Select **Start** to follow the path. The **Key** lists open issues and defines the project terms.

## Before the mailing

1. Compare the hosted schema and migration history with the [migration files](../../supabase/migrations/).
2. Rehearse the necessary changes on a disposable copy. Keep existing production data out of test fixtures.
3. Apply missing prerequisites and migrations `0027` through `0031` before the application release.
4. Deploy the matching application build.
5. Open **Guests → Missing guests**. Verify each roster against the source invitation.
6. Add each confirmed person with **Add guest**. Check the event list and plus-one allowance.
7. Use a test household to verify Yes, No, Back, meal edits, Send and a reload.
8. Review the excluded households before each campaign.

The production deployment pointed at `main` commit `769ec8e` during the audit. The local checkout lacked eight SQL files from `release/venue-reports-dates` at `a987c00`. I restored `0015`, `0017` through `0020`, and `0024` through `0026` from that branch.

The preflight check matched every migration version through `0026`. A trial transaction applied the five new migrations and rolled back successfully. Do not replay the whole directory on a populated instance. Migration `0002` contains sample data.

## State transitions and failure cases

| Flow | States and events | Observed failure or invariant | Change |
| --- | --- | --- | --- |
| Guest entry | Search → choose household → load → open, closed or unavailable | An empty guest list passed every per-guest check. | Stop before Review. Show help for a missing roster and a retry for a failed read. |
| RSVP | Guests ↔ meals ↔ optional questions ↔ Review → Send → confirmation | An intermediate save could count a draft as a final reply. Two tabs could replace each other's edits. | Keep drafts in the tab until Send. Check the revision while the household is locked. Accept an exact retry. |
| Replies | Pending → started → completed or declined | A final Yes needs all required meals. Every live guest and event needs a reply. All No means declined. | Use the active menu. Keep an eligible saved dish after retirement. Reject a duplicate guest or event answer. |
| Household | Create → active → archive or remove | Two concurrent removals could leave no guests. A stale contact form could overwrite a sheet update. | Check the final roster at commit. Guard contact and reply forms with separate versions. |
| Import | Review → validated → committed or failed | The importer could collide with placeholder replies. A retry could demote a successful run. | Update existing replies. Commit the batch once per fingerprint. Preserve the prior result after a lost response. |
| Sheet | Pending → matched, ignored or created. Undo returns a match to pending. | A stale undo could erase a newer edit. Shared email addresses could select the wrong family. | Check the row version, raw response and prior field values. Reopen changed rows for human review. |
| Opt-out | Explicit opt-out → pending replies become No → guarded undo | A status-only decline could disappear on the next calculation. A sentence such as “do not opt out” could cause a decline. | Accept a standalone opt-out. Record old replies and refuse undo after a later guest change. |
| Events | All ↔ selected → add or remove invitations → confirm deletion | Replacing the list lost unrelated invitations. Deletion could remove more data than the warning described. | Use invitation deltas. Check event revisions and related record counts before deletion. |
| Seating | Unassigned → assigned → published → private | A failed group move could leave a partial table. A later decline could expose a former tablemate. | Seat the group in one transaction. Recheck invitations and Yes replies on the public read. |
| Team | Invite → viewer, editor or owner → change or remove | Two owners each saw two owners. Both demotions could succeed. | Lock the wedding. Check the actor and the last owner again. Reject an edit to a removed member. |
| Campaign | Review → queued → sent → delivered → opened. A bounce or complaint suppresses the address. | A duplicate click could send twice. A callback could arrive before registration or overwrite an open. | Sign the recipients and content. Claim the review ID once. Store verified callbacks and replay by message ID. Recheck the reminder interval. |
| Budget | Allocate → estimate → quote → contract → deposit and balance → paid | A stale form could replace a category edit. A failed price update could leave a payment schedule. | Compare the rendered budget under lock. Store the contract and schedule together. Check exact cents on retries. |
| Reports | Live invitation and reply → guest count, dish count or event row | A first-match join could show another event's meal. A partial page could omit a guest. | Use the guest and event as a pair. Read every page in a stable order. |

## Open risks

| Priority | Remaining failure | Recommended action |
| --- | --- | --- |
| Before mailing | Existing empty rosters still need repair. A corrected screen cannot supply missing names. | Check the records against the original guest list. |
| Before release | A mismatched database can block public reads and shared rate limits. | Compare the definitions and permissions on the deployment target. |
| High | A name or email plus household selection can grant access. A private link also grants access. | Decide if this wedding requires a second check. The current paper invitation flow intentionally allows name-based entry. |
| High | The provider can accept a send before the request times out. A campaign can stop mid-list. A confirmation can fail after an RSVP commits. | Reconcile provider receipts before another send. Move dispatch to a durable worker with provider idempotency keys. |
| High | A document upload and its database record can disagree. A failed delete can leave a record with no file. | Compare storage paths with document IDs. Add a recoverable delete state and retry cleanup. |
| Medium | A late sheet read can reopen a newer row. A menu can change between CSV review and import. | Add a source version to the sync. Check the reviewed menu in the import transaction. |
| Medium | A task toggle, table drag, payment edit or event reorder can replace another editor's change. | Compare the rendered version on these writes. |
| Medium | An event deletion checks counts. Equal counts can conceal different related rows. | Compare a digest of the actual related IDs and revisions. |
| Medium | Separate pages of a report can observe different snapshots. | Use a single database snapshot for the final caterer export. |

## Verification and scope

| Evidence | Result |
| --- | --- |
| [Regression ledger](history.md) | 30 explicit fix commits among 130 reachable commits. Generated cases and targeted regression tests cover selected contracts. |
| [Finite model and replay](model/README.md) | Two four-step counterexamples reproduced in the original functions. The guarded model passed every invariant across its 19 reachable states. |
| [Concurrent writes](concurrency.md) | Six schedules passed on each of three fresh PostgreSQL clusters. Each pair used separate connections. |
| [Performance and setup](performance.md) | The automatic match exceeded 100× on both local fixtures. Network time, hosted latency and complete page speed remain unmeasured. |
| Test and build | `npm run check` passed 856 tests in 60 files and built the application. All 30 migrations ran locally. |
| Dependencies | `npm audit` reported 11 findings for the original lockfile and zero for the new one. This check does not cover every dependency risk. |

The historical review uses commit subjects and the available branches. It cannot establish coverage of private incidents or every change inside feature commits. The model checks owner retention and the persistence of recorded opens and deliveries within its bounds. It does not prove the full application correct.

## Code size

| Files | Original lines | Current lines | Net change |
| --- | ---: | ---: | ---: |
| Application and scripts | 32,934 | 30,442 | −2,492 |
| Tests and test helpers | 7,382 | 9,052 | +1,670 |
| SQL | 2,295 | 3,900 | +1,605 |

The first row includes `.ts`, `.tsx`, `.css`, `.js` and `.mjs` under `app`, `components`, `lib` and `scripts`. It excludes tests and `lib/testing`. Counts include comments and blank lines. The SQL count includes the restored migration history.

I removed unused actions, duplicate queries, completed one-time scripts, duplicate seed data and two unused direct dependencies. Database tests replace the old live probes. The application and scripts shrank 7.6%. No evidence supported a safe 50% cut. Tests and recovered migrations increased the total source size.
