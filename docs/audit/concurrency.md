# Concurrent database writes

All six schedules passed in each of three fresh PostgreSQL 17.12 clusters on Apple silicon with Node.js 22.14.0. Each cluster ran all 30 migrations through `0031_campaign_delivery.sql` and the local test stubs from `lib/testing/database.ts`.

Two separate backend processes used `READ COMMITTED`. Connection A kept its transaction open until `pg_blocking_pids` confirmed that B waited for A. Then A committed. The probe checked the result from B and the final database state.

| A writes first | B attempts to write | Observed result |
| --- | --- | --- |
| One owner demotes themselves | The other owner demotes themselves | PostgreSQL rejects the second demotion. One owner remains. |
| A category target changes | An old budget form submits a full split | `budget_changed` preserves the edited target and every other target. |
| An open callback arrives | The campaign registers the message ID | The recipient reaches `opened`. A duplicate callback keeps that state. |
| The campaign registers the message ID | An open callback arrives | The recipient reaches `opened`. A duplicate callback keeps that state. |
| An RSVP includes a dietary note | The same revision submits a different note | `rsvp_changed` preserves the first note. Its exact retry succeeds. |
| One guest leaves a two-person household | The other guest leaves | `last_guest` rolls back the second removal. One guest remains. |

These checks cover six schedules. They do not prove every interleaving. No hosted database or email provider took part.

## Reproduce on macOS arm64

Run this block from the repository root as an unprivileged user. Each probe creates a fresh cluster on a private Unix socket. Its cleanup stops PostgreSQL and removes the cluster.

```sh
(
  set -eu
  scratch=$(mktemp -d /tmp/crm-pg-XXXXXX)
  trap 'rm -rf "$scratch"' EXIT
  npm install --prefix "$scratch" --ignore-scripts --no-save --package-lock=false --no-audit --no-fund \
    @embedded-postgres/darwin-arm64@17.12.0-beta.19 pg@8.23.1
  for run in 1 2 3; do
    node docs/audit/concurrency.cjs "$scratch"
  done
)
```
