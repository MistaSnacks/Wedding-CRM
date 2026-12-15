# Guest CRM and RSVP

The public site accepts RSVPs in English, Spanish and Vietnamese. The admin site manages invitations, events, seating and the wedding budget.

## Local setup

1. Use Node.js 22.14 or later in the 22.x series.
2. Run `npm ci` with the lockfile.
3. Run `npm test` to check the code and migrations without a live database.
4. Copy `.env.example` to `.env.local` if you do not already have local settings.
5. Start a local Supabase project with `supabase start` and a compatible container runtime.
6. Copy the local Supabase URL and keys into `.env.local`.
7. Generate `SESSION_SECRET` with `openssl rand -hex 32`.
8. Run `npm run dev`.
9. Open `http://localhost:3006/rsvp`. Use the fixture email `jane.test@example.com` to test the guest flow.

The migrations include fixtures in `0002_seed.sql`. Later migrations update the fixtures. A second seed would insert duplicate primary keys.

For admin access, create a test user in local Supabase Auth. Replace the placeholder in this local SQL command.

```sql
insert into wedding_members (user_id, wedding_id, role)
values ('<auth-user-uuid>', '11111111-1111-1111-1111-111111111111', 'owner');
```

Open `http://localhost:3006/admin`. The development command `npm run dev:login -- you@example.com` prints a one-time sign-in link. It uses the Supabase project in `.env.local`.

## Environment

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public Supabase connection |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only. The service client bypasses row policies. |
| `SESSION_SECRET` | Signs the guest session |
| `NEXT_PUBLIC_APP_URL` | Base URL for links. Defaults to `http://localhost:3006`. |
| `RESEND_API_KEY`, `RESEND_FROM`, `RESEND_REPLY_TO` | Configure production email. Without an API key, local development writes previews to `.emails/`. |
| `RESEND_WEBHOOK_SECRET` | Optional. Enables verified delivery updates at `/api/webhooks/resend`. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Optional shared rate limits. Otherwise production calls PostgreSQL `consume_rate_limit`. |
| `CRON_SECRET` | Separate secret for the Monday sync at 15:00 UTC |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `SAVE_THE_DATE_SHEET_ID`, `SAVE_THE_DATE_RANGE` | Optional Google Sheets sync. The route skips a sync without credentials. |

## Build and deploy

1. Run `npm test`.
2. Run `npm run build`. The font loader needs access to Google Fonts.
3. Compare the target database migration history with `supabase/migrations/`.
4. Test missing migrations in a disposable project first. The initial migrations include fixed test tokens and addresses.
5. Apply the verified migrations before the application release. Production access checks depend on `consume_rate_limit`.
6. Configure the production environment in Vercel.
7. Verify the Supabase Auth redirect URL for `/admin/auth/callback`.

Email and RSVPs work without a webhook. By default, the CRM skips callbacks and records a successful send as `sent`.
To track delivery and suppress addresses after bounces or complaints, configure the Resend webhook and set `RESEND_WEBHOOK_SECRET`.

The public flow opens a household after a name or email search and confirmation. Treat a direct RSVP link as private.

See [performance and setup checks](docs/audit/performance.md) for measurements and remaining risks.

See the [audit and release checklist](docs/audit/README.md) before the next deployment. The [interactive state map](docs/ste-map/states.html) opens from disk.
