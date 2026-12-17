# KRAVE — Public Launch Checklist

**Last reviewed:** 13 Dec 2026 · **App domain:** `kraveapp.date` · **Image domain:** `images.kraveapp.date`

## Readiness summary

**Not ready for public launch yet.** The app is being configured for a self-hosted VPS, PostgreSQL on the same VPS, Cloudflare R2 image storage/CDN, and the `kraveapp.date` domain. The privacy notice identifies **KRAVE App** as service operator. Remaining launch blockers include legal review, R2 bucket/custom-domain credentials and live upload verification, VPS/DNS deployment, Resend verification, and the operational checks below. No production deployment is configured or claimed.

Status key: **[x]** implemented and checked in code; **[~]** partially complete; **[ ]** operator action or outstanding work.

## P0 — Required before public signups

- [x] **18+ enforcement:** Registration requires an integer age of 18–99, a separate mandatory “I am 18+” checkbox, and affirmative Terms/Privacy consent. The API rejects missing consent and invalid/underage values; age and legal acceptance timestamps plus document versions are recorded. Login and authenticated HTTP/socket access also reject underage accounts. This is self-declared, not DOB or identity verification.
- [~] **Terms, Privacy and consent:** In-app Terms of Service and Privacy Policy explain eligibility, conduct, moderation, data uses, public image delivery, providers, retention and request paths. Acceptance is enforced server-side and timestamped. Obtain Australian legal/privacy review and confirm required operator/entity disclosures before launch.
- [x] **Messaging:** REST and Socket.IO enforce 3 free unmatched messages per user per rolling 24 hours; messages after that require a mutual match. Match chats are unlimited, intro conversations remain available, and block checks apply. Local PostgreSQL API smoke-tested.
- [x] **Report moderation:** A dedicated moderation console includes report filters, member search, moderator editing of member names/bios to remove explicit or abusive wording, photo review/removal, support inbox and temporary/permanent account suspension with reason, expiry, session revocation and lift controls. No automated NSFW screening is included; use manual review for reports.
- [x] **Abuse protection:** Signup/login/Google/password-reset share a 30-attempt per-IP/15-minute limiter; report/support routes have separate throttles; new swipes default to 25 per rolling 24 hours via `SWIPE_LIMIT`; unmatched messages are limited to 3 per rolling 24 hours using PostgreSQL records. In-process rate limits are single-instance.
- [~] **Email verification and password reset:** Mandatory email verification and one-hour, single-use password-reset tokens with Resend delivery are implemented. Production startup requires `RESEND_API_KEY` and a non-placeholder `EMAIL_FROM`. **Before launch:** configure a real Resend key and verified sender, then verify production delivery and both account flows.
- [x] **Demo isolation:** Demo UI is hidden in production; demo seeding is guarded against production and the Compose default is seed-off. Keep production `SEED_ON_EMPTY=false` and use a clean production database. Use the development-only **Try the demo account** button; seed passwords are random and never printed.
- [x] **Show Me and profile visibility:** Signup stores the selected preference; profile updates persist it. The hide setting removes a profile from Discover, Search, Nearby and new unmatched message starts while preserving existing matches/chats. Local API smoke-tested.
- [x] **Nearby browse:** A dedicated distance-sorted profile grid is available at `/discover/nearby`; it respects distance, gender preferences, blocks and hidden profiles.
- [x] **Account deletion:** Profile has a confirmation flow and `DELETE /api/me` removes the account and associated database records/photo files. API smoke-tested.
- [x] **Support/privacy request path:** Public `/support` form submits validated, rate-limited requests to a persistent database inbox visible only to admins; admins can mark requests reviewed or delete them. End-to-end API smoke-tested. There are no email notifications, so an operator must monitor the inbox and reply manually. Once deployed, the intended URL is `https://kraveapp.date/support`.
- [x] **Environment/repository hygiene:** `.env.example` and `.gitignore` are present; secrets, local databases, uploads and build outputs are ignored. Previously tracked `client/dist` output has been removed; build from source instead.

## P1 — Required before advertising

- [x] **Public landing page:** Logged-out visitors see the KRAVE pitch, app overview and install guidance; share metadata is present.
- [~] **Domain and sharing:** Caddy and `APP_URL` are configured for `kraveapp.date`. **Operator check:** point Cloudflare DNS to the VPS and verify HTTPS/Full (strict); configure `images.kraveapp.date` as the R2 bucket custom domain.
- [~] **R2 storage/CDN:** Public profile photos use the custom-domain bucket; private photos and chat attachments use a separate non-public bucket and authenticated endpoints. **Operator check:** create both buckets, keep the private bucket non-public and without a custom domain, scope credentials to both, set R2 variables, and test upload, match-only access, participant-only message-image access, deletion, and cache headers.
- [~] **PWA & notifications:** 192/512 icons, Apple touch icon, manifest, service worker and iOS metadata are present. In-app, browser-push, and opt-in email channels for message/match/admin-report alerts are implemented. **Operator check:** configure stable VAPID keys, test email settings, then install and exercise push on real Android and iOS devices.
- [~] **Self-hosted deployment:** Docker image bundles PostgreSQL; Compose runs the app with persistent `/data` and Caddy; the app port is not publicly exposed. **Operator action:** provision and deploy to a Linux VPS, then run production smoke checks. No VPS/DNS/live deployment has been completed here.
- [~] **Monitoring:** Compose health-checks the app and `/api/health` reports database/storage; Caddy access logs and app warnings/errors go to container logs. **Operator action:** set up an external uptime alert for `https://kraveapp.date/api/health` after DNS/TLS deployment.
- [x] **Security headers and CORS:** Helmet/CSP and security headers are configured; cross-origin access is disabled unless explicitly allowlisted. Production auth does not use URL-token fallback. **Operator check:** verify headers and same-origin app/socket behavior on the deployed domain.
- [~] **Backups:** PostgreSQL backup script is present. **Operator action:** schedule off-server backups and test a restore before launch; a persistent Docker volume alone is not a backup.

## P2 — Follow-up / scale

- [~] **Notifications:** In-app, opt-in email, and browser push for messages, matches, and admin safety reports are implemented; verify email preferences and configure VAPID keys and test delivery on real devices. Add Socket.IO/Redis only when scaling beyond one app instance.
- [ ] Photo verification and automated NSFW screening.
- [ ] Photo EXIF stripping and automated NSFW screening (R2 CDN storage is in the launch implementation).
- [ ] SQL-side discovery/search filtering and pagination for larger user counts.
- [ ] Real GPS location, analytics/crash reporting and referral flow.
- [ ] Add a committed automated API/browser test suite; current smoke checks are manual.

## Production operator checklist

- [ ] Get legal/privacy review of the KRAVE App operator disclosure; confirm any required formal entity/address details and publish/test `/support` on the live domain.
- [ ] Confirm an admin account via `ADMIN_EMAILS` and exercise report review/photo removal.
- [ ] Provision a Linux VPS; point `kraveapp.date` DNS to it and allow TCP 80/443.
- [ ] Back up the current PostgreSQL database and `/data` before first R2-enabled startup (legacy image URLs migrate automatically).
- [ ] Create the public R2 profile-image bucket and attach `images.kraveapp.date` as its custom domain; create a separate non-public R2 bucket for private photos/chat images, attach no domain to it, and scope the server token to both buckets.
- [ ] Copy `.env.example` to `.env`; set unique strong `JWT_SECRET` and `POSTGRES_PASSWORD`, `SEED_ON_EMPTY=false`, `APP_URL=https://kraveapp.date`, `ADMIN_EMAILS`, `RESEND_API_KEY`, verified `EMAIL_FROM`, `STORAGE_DRIVER=r2`, and all R2 variables.
- [ ] Assign an operator to monitor the admin support inbox and manually respond to privacy/support requests.
- [ ] Deploy with `docker compose up -d --build`; confirm app, bundled PostgreSQL and Caddy are healthy and `/api/health` reports PostgreSQL.
- [ ] Configure an external uptime monitor for `https://kraveapp.date/api/health`; verify alerts and VPS log retention/rotation.
- [ ] Verify signup/age/legal gates, reset email, report moderation, match/chat, account deletion, and PWA install on real devices.
- [ ] Test private-photo upload/removal, confirm only mutual matches can load them (including after unmatching or blocking), and verify image messages render only for their two participants; confirm neither private bucket nor cached endpoint responses are public.
- [ ] Test passkey registration, passwordless login, password login fallback, passkey removal, and email-verification denial on supported HTTPS browsers/devices; confirm configured `APP_URL`/WebAuthn RP host and origins match the public site.
- [ ] Schedule off-server backups and perform a restore test.

## Verification performed in this workspace

- [x] Client production build (`npm run build`).
- [x] Server syntax checks and PostgreSQL database smoke check.
- [x] API smoke checks for underage/legal signup rejection, `show_me` on signup/edit, match-only messaging, invalid reset-token rejection, account deletion, admin report/photo moderation, public support submission/admin inbox/resolve/delete, and health.
- [x] Consent/mobility moderation smoke checks: missing age checkbox and under-18 signup rejected; consent timestamps and policy versions persisted; report review/resolve, photo removal, timed suspension/login lockout/unban, and admin account search passed.
- [ ] Moderator name/bio-edit authorization test added to the local PostgreSQL smoke script; pending execution in an isolated test database.
- [x] Auth rate-limit smoke check returned HTTP 429 after the configured per-IP threshold.
- [x] Confirmed production startup rejects missing Resend/sender configuration and checked security response headers.
- [ ] R2 credentials/custom domain were not available here, so live object upload, CDN caching and deletion could not be exercised.
- [ ] Docker image build: not run; Docker is unavailable in the workspace.
- [ ] SQLite runtime test: not run; the local `better-sqlite3` native binding is unavailable in this environment.
- [ ] Live Resend, VPS/DNS/TLS, restore, legal-review and real-device checks: require operator configuration and are outstanding.
