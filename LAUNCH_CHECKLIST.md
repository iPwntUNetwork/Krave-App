# KRAVE — Public Launch Checklist

**Last reviewed:** 13 Dec 2026 · **App domain:** `kraveapp.date` · **Image domain:** `images.kraveapp.date`

## Readiness summary

**Not ready for public launch yet.** The app is being configured for a self-hosted VPS, PostgreSQL on the same VPS, Cloudflare R2 image storage/CDN, and the `kraveapp.date` domain. The privacy notice identifies **KRAVE App** as service operator. Remaining launch blockers include legal review, R2 bucket/custom-domain credentials and live upload verification, VPS/DNS deployment, Resend verification, and the operational checks below. No production deployment is configured or claimed.

Status key: **[x]** implemented and checked in code; **[~]** partially complete; **[ ]** operator action or outstanding work.

## P0 — Required before public signups

- [x] **18+ enforcement:** Registration requires an integer age of 18–99; invalid/underage accounts are rejected at login and authenticated HTTP/socket access. Profile age edits are validated too. This is a self-declared age gate, not DOB or identity verification.
- [~] **Terms, Privacy and affirmative age/legal consent:** Signup requires the checkbox in the UI and `termsAccepted: true` at the API; acceptance time is stored. Starter Terms/Privacy/Safety copy identifies KRAVE App as service operator, and a same-origin `/support` request page/inbox is present. **Before launch:** obtain appropriate Australian legal/privacy review and confirm whether any formal entity/address disclosures are required; starter text is not legal advice.
- [x] **Match-required messaging:** REST history/send and Socket.IO message/typing handlers require a mutual match and respect blocks. Smoke-tested unmatched rejection and matched send.
- [x] **Report moderation:** Admin report list, resolve, ban/unban, and reported-user photo review/removal are available in the Profile moderation view. The admin photo-removal flow is API-smoke-tested. No automated NSFW screening is included; use manual review for reports.
- [~] **Password reset:** Hashed, one-hour, single-use reset tokens and Resend delivery are implemented. Production startup fails unless `RESEND_API_KEY` and a non-placeholder `EMAIL_FROM` are supplied. **Before launch:** configure a real Resend key and verified sender, then verify actual delivery and the reset flow. Email verification is not implemented.
- [x] **Demo isolation:** Demo UI is hidden in production; demo seeding is guarded against production and the Compose default is seed-off. Keep production `SEED_ON_EMPTY=false` and use a clean production database. Demo credentials are for the development preview only: `demo@kraveapp.date / demo1234`.
- [x] **Show Me preference:** Signup stores the selected preference; profile updates persist it as well.
- [x] **Account deletion:** Profile has a confirmation flow and `DELETE /api/me` removes the account and associated database records/photo files. API smoke-tested.
- [x] **Support/privacy request path:** Public `/support` form submits validated, rate-limited requests to a persistent database inbox visible only to admins; admins can mark requests reviewed or delete them. End-to-end API smoke-tested. There are no email notifications, so an operator must monitor the inbox and reply manually. Once deployed, the intended URL is `https://kraveapp.date/support`.
- [x] **Environment/repository hygiene:** `.env.example` and `.gitignore` are present; secrets, local databases, uploads and build outputs are ignored. Previously tracked `client/dist` output has been removed; build from source instead.

## P1 — Required before advertising

- [x] **Public landing page:** Logged-out visitors see the KRAVE/Skout transition message, app overview and install guidance; share metadata is present.
- [~] **Domain and sharing:** Caddy and `APP_URL` are configured for `kraveapp.date`. **Operator check:** point Cloudflare DNS to the VPS and verify HTTPS/Full (strict); configure `images.kraveapp.date` as the R2 bucket custom domain.
- [~] **R2 storage/CDN:** Code uploads/deletes photos in R2 and returns public custom-domain URLs; static hashed assets have long-lived cache headers. **Operator check:** create the bucket/token/custom domain, set R2 variables, and test live upload, CDN delivery, deletion/cache expiry, and content/cache headers.
- [~] **PWA:** 192/512 icons, Apple touch icon, manifest, service worker and iOS metadata are present. **Operator check:** install and exercise it on real iOS and Android devices.
- [~] **Self-hosted deployment:** Docker image bundles PostgreSQL; Compose runs the app with persistent `/data` and Caddy; the app port is not publicly exposed. **Operator action:** provision and deploy to a Linux VPS, then run production smoke checks. No VPS/DNS/live deployment has been completed here.
- [x] **Security headers and CORS:** Helmet/CSP and security headers are configured; cross-origin access is disabled unless explicitly allowlisted. Production auth does not use URL-token fallback. **Operator check:** verify headers and same-origin app/socket behavior on the deployed domain.
- [~] **Backups:** PostgreSQL backup script is present. **Operator action:** schedule off-server backups and test a restore before launch; a persistent Docker volume alone is not a backup.

## P2 — Follow-up / scale

- [ ] Push notifications and multi-instance Socket.IO/Redis if scaling beyond one app instance.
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
- [ ] Create the R2 profile-image bucket, scope an API token to it, and attach `images.kraveapp.date` as its custom domain.
- [ ] Copy `.env.example` to `.env`; set unique strong `JWT_SECRET` and `POSTGRES_PASSWORD`, `SEED_ON_EMPTY=false`, `APP_URL=https://kraveapp.date`, `ADMIN_EMAILS`, `RESEND_API_KEY`, verified `EMAIL_FROM`, `STORAGE_DRIVER=r2`, and all R2 variables.
- [ ] Assign an operator to monitor the admin support inbox and manually respond to privacy/support requests.
- [ ] Deploy with `docker compose up -d --build`; confirm app, bundled PostgreSQL and Caddy are healthy and `/api/health` reports PostgreSQL.
- [ ] Verify signup/age/legal gates, reset email, report moderation, match/chat, account deletion, and PWA install on real devices.
- [ ] Schedule off-server backups and perform a restore test.

## Verification performed in this workspace

- [x] Client production build (`npm run build`).
- [x] Server syntax checks and PostgreSQL database smoke check.
- [x] API smoke checks for underage/legal signup rejection, `show_me` on signup/edit, match-only messaging, invalid reset-token rejection, account deletion, admin report/photo moderation, public support submission/admin inbox/resolve/delete, and health.
- [x] Confirmed production startup rejects missing Resend/sender configuration and checked security response headers.
- [ ] R2 credentials/custom domain were not available here, so live object upload, CDN caching and deletion could not be exercised.
- [ ] Docker image build: not run; Docker is unavailable in the workspace.
- [ ] SQLite runtime test: not run; the local `better-sqlite3` native binding is unavailable in this environment.
- [ ] Live Resend, VPS/DNS/TLS, restore, legal-review and real-device checks: require operator configuration and are outstanding.
