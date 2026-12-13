# KRAVE — Public Launch Checklist

**Last reviewed:** 13 Dec 2026 · **Temporary domain:** `krave.aetherkey.pro` · **Planned `krave.app` purchase:** 16 Dec 2026

## Readiness summary

**Not ready for public launch yet.** The main application-side fixes and an in-app Contact & Privacy Requests page/inbox are implemented on the current branch and tracked in [PR #5](https://github.com/iPwntUNetwork/Krave-App/pull/5). The privacy notice now identifies **KRAVE App** as the service operator. Remaining launch blockers include legal review of the operator disclosure, real Resend configuration, and the VPS/DNS/deployment and operational checks below. No production deployment is configured or claimed.

Status key: **[x]** implemented and checked in code; **[~]** partially complete; **[ ]** operator action or outstanding work.

## P0 — Required before public signups

- [x] **18+ enforcement:** Registration requires an integer age of 18–99; invalid/underage accounts are rejected at login and authenticated HTTP/socket access. Profile age edits are validated too. This is a self-declared age gate, not DOB or identity verification.
- [~] **Terms, Privacy and affirmative age/legal consent:** Signup requires the checkbox in the UI and `termsAccepted: true` at the API; acceptance time is stored. Starter Terms/Privacy/Safety copy identifies KRAVE App as service operator, and a same-origin `/support` request page/inbox is present. **Before launch:** obtain appropriate Australian legal/privacy review and confirm whether any formal entity/address disclosures are required; starter text is not legal advice.
- [x] **Match-required messaging:** REST history/send and Socket.IO message/typing handlers require a mutual match and respect blocks. Smoke-tested unmatched rejection and matched send.
- [x] **Report moderation:** Admin report list, resolve, ban/unban, and reported-user photo review/removal are available in the Profile moderation view. The admin photo-removal flow is API-smoke-tested. No automated NSFW screening is included; use manual review for reports.
- [~] **Password reset:** Hashed, one-hour, single-use reset tokens and Resend delivery are implemented. Production startup fails unless `RESEND_API_KEY` and a non-placeholder `EMAIL_FROM` are supplied. **Before launch:** configure a real Resend key and verified sender, then verify actual delivery and the reset flow. Email verification is not implemented.
- [x] **Demo isolation:** Demo UI is hidden in production; demo seeding is guarded against production and the Compose default is seed-off. Keep production `SEED_ON_EMPTY=false` and use a clean production database. Demo credentials are for the development preview only: `demo@krave.app / demo1234`.
- [x] **Show Me preference:** Signup stores the selected preference; profile updates persist it as well.
- [x] **Account deletion:** Profile has a confirmation flow and `DELETE /api/me` removes the account and associated database records/photo files. API smoke-tested.
- [x] **Support/privacy request path:** Public `/support` form submits validated, rate-limited requests to a persistent database inbox visible only to admins; admins can mark requests reviewed or delete them. End-to-end API smoke-tested. There are no email notifications, so an operator must monitor the inbox and reply manually. Once deployed, the intended URL is `https://krave.aetherkey.pro/support`.
- [x] **Environment/repository hygiene:** `.env.example` and `.gitignore` are present; secrets, local databases, uploads and build outputs are ignored. Previously tracked `client/dist` output has been removed; build from source instead.

## P1 — Required before advertising

- [x] **Public landing page:** Logged-out visitors see the KRAVE/Skout transition message, app overview and install guidance; share metadata is present.
- [~] **Domain and sharing:** Caddy and `APP_URL` are configured for `krave.aetherkey.pro`. **Operator check:** point DNS to the VPS and verify HTTPS. After purchasing `krave.app`, update DNS, Caddy and `APP_URL` (retain the temporary domain as an alias if desired).
- [~] **PWA:** 192/512 icons, Apple touch icon, manifest, service worker and iOS metadata are present. **Operator check:** install and exercise it on real iOS and Android devices.
- [~] **Self-hosted deployment:** Docker image bundles PostgreSQL; Compose runs the app with persistent `/data` and Caddy; the app port is not publicly exposed. **Operator action:** provision and deploy to a Linux VPS, then run production smoke checks. No VPS/DNS/live deployment has been completed here.
- [x] **Security headers and CORS:** Helmet/CSP and security headers are configured; cross-origin access is disabled unless explicitly allowlisted. Production auth does not use URL-token fallback. **Operator check:** verify headers and same-origin app/socket behavior on the deployed domain.
- [~] **Backups:** PostgreSQL backup script is present. **Operator action:** schedule off-server backups and test a restore before launch; a persistent Docker volume alone is not a backup.

## P2 — Follow-up / scale

- [ ] Push notifications and multi-instance Socket.IO/Redis if scaling beyond one app instance.
- [ ] Photo verification and automated NSFW screening.
- [ ] Object storage/CDN and photo EXIF stripping.
- [ ] SQL-side discovery/search filtering and pagination for larger user counts.
- [ ] Real GPS location, analytics/crash reporting and referral flow.
- [ ] Add a committed automated API/browser test suite; current smoke checks are manual.

## Production operator checklist

- [ ] Get legal/privacy review of the KRAVE App operator disclosure; confirm any required formal entity/address details and publish/test `/support` on the live domain.
- [ ] Confirm an admin account via `ADMIN_EMAILS` and exercise report review/photo removal.
- [ ] Provision a Linux VPS; point `krave.aetherkey.pro` DNS to it and allow TCP 80/443.
- [ ] Copy `.env.example` to `.env`; set unique strong `JWT_SECRET` and `POSTGRES_PASSWORD`, `SEED_ON_EMPTY=false`, `APP_URL`, `ADMIN_EMAILS`, `RESEND_API_KEY`, and a verified `EMAIL_FROM`.
- [ ] Assign an operator to monitor the admin support inbox and manually respond to privacy/support requests.
- [ ] Deploy with `docker compose up -d --build`; confirm app, bundled PostgreSQL and Caddy are healthy and `/api/health` reports PostgreSQL.
- [ ] Verify signup/age/legal gates, reset email, report moderation, match/chat, account deletion, and PWA install on real devices.
- [ ] Schedule off-server backups and perform a restore test.
- [ ] After purchasing `krave.app` on the 16th, update DNS, Caddy and `APP_URL`, then repeat the production checks.

## Verification performed in this workspace

- [x] Client production build (`npm run build`).
- [x] Server syntax checks and PostgreSQL database smoke check.
- [x] API smoke checks for underage/legal signup rejection, `show_me` on signup/edit, match-only messaging, invalid reset-token rejection, account deletion, admin report/photo moderation, public support submission/admin inbox/resolve/delete, and health.
- [x] Confirmed production startup rejects missing Resend/sender configuration and checked security response headers.
- [ ] Docker image build: not run; Docker is unavailable in the workspace.
- [ ] SQLite runtime test: not run; the local `better-sqlite3` native binding is unavailable in this environment.
- [ ] Live Resend, VPS/DNS/TLS, restore, legal-review and real-device checks: require operator configuration and are outstanding.
