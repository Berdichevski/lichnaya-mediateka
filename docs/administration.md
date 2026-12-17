# RenFlix administration

The sole permitted administrator is an existing app-owned account.
Authorization requires both the normalized `RENFLIX_ADMIN_EMAIL` and the
immutable `RENFLIX_ADMIN_USER_ID`. A missing setting
disables administration. No request body, external identity header or client
flag can assign this role.

The ID differs between local and hosted databases. Resolve the account in each
environment's `users` table; never copy the local ID into hosted settings.
Configure hosted runtime values through Sites, not `.openai/hosting.json`.
Publish administration changes only with the user's authorization, after checking
that the hosted setting points to the existing permitted account.

The profile links to `/admin` only for the administrator. Both that page and every
`/api/admin/*` handler enforce authorization independently. The administrator can
edit and delete every title without changing its uploader. Upload sessions remain
private to their creator. Deleting a title cleans up files contributed by all
authorized uploaders. Active processing must be stopped before deletion; saving
transactions cannot be cancelled mid-commit.

Analytics use app-owned D1 records, not external trackers. A visible-tab heartbeat
updates presence once per minute; "online" means observed in the last two minutes.
Playback starts are deduplicated per viewer/title for five minutes. The log records
logins, registrations, uploads, ready videos, metadata changes, deletions and
administrator cancellations. Events are retained for approximately 90 days with
bounded cleanup; daily active-user counts are stored separately. Existing progress
records provide historical started-video counts, not total hours watched.

Local validation: `node --test tests/*.test.mjs`, TypeScript, ESLint,
`node scripts/test-admin-api.mjs`, `node scripts/test-profile-library-api.mjs`,
and `pnpm build`. API tests require the local dev server and configured local
administrator. They create temporary sessions and test-only media; no production
account or movie is modified.
