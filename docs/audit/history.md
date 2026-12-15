# Regression coverage

The local and remote branches contain 130 distinct commits. Thirty commit subjects start with `fix`. Two fixes occur only on `release/venue-reports-dates`.

Run `git log --branches --remotes --format='%h %s' --grep='^fix[( :]'` to reproduce the list. The audit used `main` at `769ec8e` and the release at `a987c00`.

Run `npm test` to check these contracts. Each row identifies a regression and its executable check. A generated test samples inputs. It cannot prove every execution schedule.

| Commits | Contract | Tests under `lib/` |
| --- | --- | --- |
| `769ec8e`, `7a58993` | Require one reply per invited guest and event. Check eligible meals. Retry a plus-one without a second seat. | `domain/rsvp-flow.property.test.ts`, `data/rsvp-database.test.ts`, `domain/rsvp-ui.test.ts` |
| `a987c00`, `9fb483e`, `bf42f3f` | Omit the clock for date-only events. Render without a locale write or a new session. | `format/event-clock.property.test.ts` |
| `dba3b69` | Import over trigger-created replies. Restrict a dish to the correct event. Preserve an eligible hidden choice. Deny viewer edits. | `data/import-database.property.test.ts`, `domain/rsvp-flow.property.test.ts`, `data/admin.property.test.ts` |
| `e6feb80` | Limit document size and keep download names on one path segment. | `data/guest-metrics.property.test.ts` |
| `e2e7068` | Keep the retired shuttle question out of active questions. | `data/database.property.test.ts`, `format/event-clock.property.test.ts` |
| `cf0d970`, `115cb88` | Preserve unknown prices, exact cents and paid flags. Flag overpayment. Avoid false alerts for zero benchmarks. | `data/budget.property.test.ts`, `data/admin.property.test.ts` |
| `de00b23` | Filter unrelated activity before the guest feed limit. | `data/guest-metrics.property.test.ts`, `reports/export.test.ts` |
| `4c514a9` | Scope seating edits and cache changes to one wedding. Guard writes. Close at the exact deadline. | `data/seating.test.ts`, `data/admin.property.test.ts`, `format/event-clock.property.test.ts` |
| `e5716cf` | Reject wildcard characters in invite codes. The current entry flow uses names or email. | `data/guest-metrics.property.test.ts` |
| `b53e028`, `02fff47` | Preserve manual invitation exceptions and hidden replies. Apply only changed invitations. Propagate login redirects. | `data/event-database.property.test.ts`, `data/admin.property.test.ts`, `data/guest-metrics.property.test.ts` |
| `e1eba8f`, `66bb4eb` | Respect exclusions and curated invitations. Scope meals. Derive status from replies. Refuse a replay. | `data/import-database.property.test.ts` |
| `4f5b848`, `0e22a60` | Count each skipped row once. Keep word breaks in the actual review text. | `csv/import.property.test.ts` |
| `6c586fd`, `0221ebc` | Group by envelope. Recover unnamed seats. Count occupied plus-one slots. Apply household exclusions to all guests. | `csv/import.property.test.ts` |
| `dd651f6` | Count distinct guests per dish across events. | `data/guest-metrics.property.test.ts` |
| `0822265` | Save a nonempty manual roster atomically. The manual form now calls `create_household_atomic` directly. | `data/admin.property.test.ts`, `data/rsvp-database.test.ts` |
| `8bc85cd` | Preserve postal field order, viewer exports and meal context in the preview. | `reports/export.test.ts`, `csv/import.property.test.ts` |
| `7b3c633` | Keep comment markers inside quoted strings. | `csv/generality.test.ts` |
| `7795706` | Reject stale review data. Resolve retries after a lost reply. Preserve valid partial imports. | `csv/import.property.test.ts`, `data/import-database.property.test.ts` |
| `df358b0`, `61c06fa`, `ccd88e8` | Restrict database functions to the service role. Fail the test if a bad second row leaves any writes. | `data/database.property.test.ts`, `data/import-database.property.test.ts` |
| `73d86af` | Match login callbacks to the Supabase allowlist for local and production origins. | `auth-redirect.property.test.ts` |

## Limits

- The list covers explicit fixes in reachable branches. It excludes unpublished incidents and cannot identify every defect in feature commits.
- The CSV properties also check tag collection from `c62d7be`. The date properties also check calendar days from `84ade96`.
- The SQL tests use isolated PostgreSQL through PGlite. They replace the live writes in `scripts/verify-import-rpc.mjs`. They cannot establish hosted configuration or concurrent transaction timing.
- The page test calls the page function and renders its result. It does not exercise a streamed Next.js response.
- The document tests do not upload files. The login test does not deliver email.
- The regression tests do not generate keyboard focus, phone layouts, all translated error messages or browser disconnects.
- The release also changed menu controls, viewer navigation and table placement. The properties cover selected data rules. They leave those full UI workflows open.
