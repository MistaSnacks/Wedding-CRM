# Performance and setup audit

The automatic sheet match exceeded the 100× target on two local fixtures. These results apply only to the decision step. They exclude database requests and network time.

## Reproduce the measurements

Run `node --experimental-strip-types scripts/benchmark-sheet.mjs` from the repository root.

| Input | Previous median | New median | Ratio |
| --- | ---: | ---: | ---: |
| 72 rows, 250 guests | 37.279 ms | 0.01475 ms | 2,527× |
| 250 rows, 1,000 guests | 519.572 ms | 0.05642 ms | 9,209× |

The script compares the automatic decisions against the algorithm at `769ec8e`. It checks that the results match before it measures either version. The fixtures mix exact matches with blank and unknown emails. Each household has two guests. No two households share an email in these fixtures.

Node.js `22.14.0` ran seven timed batches after a warm-up. Each old batch ran once. Each new batch averaged 100 runs, including construction of a new index each time. The median uses the fourth batch after a sort by duration.

## RSVP read volume

The old request read replies for the entire wedding. The new request reads only replies for the selected household. A test with three replies exercises one guest at three events. The transfer size depends on the roster and invitations.

A zero-row PostgREST request checked the nested relationships against the configured schema. It omitted the new revision column. Check the complete route after the migration.

## What changed

| Path | Previous behavior | Local change and evidence |
| --- | --- | --- |
| Automatic sync | It scored every name before it discarded every name match. | `lib/sync/run.ts:119` uses the email index at `lib/sync/match.ts:198`. A shared email between households needs a human decision. |
| Review | A unique email could leave a reopened row without any manual candidate. | `app/admin/(dashboard)/imports/page.tsx:48` offers the household to the reviewer. Only unresolved identities need fuzzy scores. |
| Directory | The first 200 households could hide an empty household. | `lib/data/households.ts` filters all pages before the limit. The test places the empty household at position 1,001. |
| Guest lookup | The public search read all guest fields, notes and tokens into the server. | `lib/data/households.ts` reads names, IDs and the contact email. It omits archived households. |
| Dashboard | The old query fetched 200 activities before it filtered guest actions. | `lib/data/activity.ts` filters in the database. The overview requests at most eight records. |
| Counts | Each guest caused a full scan of every reply. | `lib/data/metrics.ts:24` computes the sets in linear time. Generated tests compare the result with the full scans. |
| Addresses | A single-page export made seven table requests. | `lib/reports/guest.ts:66` makes one. The route tests check the request and the postal field order. |
| Meals and seats | A first-match search could give a guest the wrong event's meal or table. | `lib/reports/guest.ts:17` joins by guest and event. The caterer file now gives one row per guest per accepted event. |
| Access | Several admin pages read the default wedding. | `lib/admin-auth.ts:14` shares one membership lookup within a React render. The pages use that membership. |
| Rate limits | Each function instance kept its own counters. | `lib/limiter.ts:22` uses shared fixed windows in production. It denies access if the store fails. |
| Cache | A delayed read could undo a newer invalidation. | `lib/limiter.ts:65` skips the local cache in production. In development, the old promise cannot replace a new entry. |
| Setup | The tracked migrations and the separate seed inserted identical primary keys. | `supabase/config.toml:60` disables the second seed. The migrations own the fixtures. |

## Build inputs

The tracked tree at `769ec8e` contained 58,073,085 bytes. The top-level paths in `.vercelignore` exclude 20,663,074 of those bytes from a CLI upload, about 36%. The count uses uncompressed Git blob sizes from `git ls-tree -rl 769ec8e`. It excludes local files outside Git. It does not measure Vercel transfer time or change the public downloads.

## Remaining risks

- The local tests use a synthetic Supabase transport. They verify query construction and failed pages. They do not measure hosted latency.
- Separate page requests do not share a database snapshot. A concurrent change can shift a page boundary or separate related records.
- The sync still needs a household read and a database decision for each automatic match. The cron route allows 60 seconds.
- The public search still reads the complete projected directory. Measure the live response size before a larger rollout.
- The shared film uses a 20 MB source. The CSS for reduced motion hides the video. Actual network transfers depend on the browser.
- The fixed rate window differs from the old sliding window. Protect the database migration order. A missing `consume_rate_limit` blocks production access without Redis.
- The benchmark excludes production traffic, email delivery and hosted database latency.
