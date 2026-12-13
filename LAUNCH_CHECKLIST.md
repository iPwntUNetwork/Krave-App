# KRAVE — Public Launch Audit
**Date:** 13 Dec 2026 · **Skout shutdown:** 18 Dec 2026 (5 days) · **Repo:** `iPwntUNetwork/Krave-App` @ `8eaf45f`

> **TL;DR:** The app is ~80% built and the core loop works (signup → swipe → match → chat). But it is **not yet safe or legal to open to the public**. There are 8 P0 blockers that must be fixed before strangers sign up, plus a landing page + domain needed before you can advertise on Skout. Everything else is polish/scale.

---

## ✅ What's already done (and good)

| Area | Status |
|---|---|
| **Stack** | React 18 + Vite · Express + Socket.io · bundled PostgreSQL in the production Docker image / SQLite for local development |
| **Auth** | bcrypt + JWT (30d), rate-limited, `trust proxy`, graceful shutdown |
| **Profiles** | Name/age/gender/bio/interests/suburb, "Show me" preference, GPS distance |
| **Photos** | Up to 6 per profile, client resize to 1024px JPEG, set-main/delete/reorder, carousel + dots |
| **Discovery** | Swipe deck sorted by distance, distance/age filters, drag + tap, undo |
| **Search** | Skout-style browse: text, interest chips, distance/age/online filters, sort nearest/active/newest |
| **Matching** | Mutual like = match, live "It's a match!" toast via Socket.io |
| **Chat** | Realtime, typing indicators, unread badges, presence ("Active now") |
| **Safety (basic)** | Block severs likes both ways, report with reasons |
| **Deploy** | Multi-stage Docker image with bundled PostgreSQL; Docker Compose + Caddy on a Linux VPS; health endpoint and static caching |
| **Branding** | `banner.png` + `icon.png` exist, PWA manifest (partial), mobile-first 480px shell |

Demo login (dev only): `demo@krave.app / demo1234`

---

## 🚀 Work completed in the current launch sprint

- [x] Server-side 18+ validation on signup and age edits; required signup acknowledgement
- [x] Match + block checks on REST and Socket.IO message send, conversation history, and typing
- [x] Production demo button hidden; server seeding guarded from `NODE_ENV=production`; deployment defaults now seed-off
- [x] Signup `show_me` preference is persisted
- [x] Terms, Privacy, Safety pages (starter copy; not legal advice), public campaign landing content and OG metadata
- [x] Account deletion endpoint and Profile control
- [x] Password reset token flow (one-hour expiry, hashed token, single use); production email still requires Resend setup
- [x] Admin reports list, resolve, ban/unban endpoints and Profile moderation view (`ADMIN_EMAILS`)
- [x] Same-origin CORS default, removed URL-token auth, secure profile coordinates (precise coordinates returned only to owner)
- [x] Production Docker image bundles PostgreSQL; production fails fast unless the entrypoint supplies PostgreSQL `DATABASE_URL`; SQLite is local-development fallback only
- [x] Added a seeded PostgreSQL demo runner (`cd server && npm run demo`) and started the live preview
- [x] PWA icons, service worker, launch metadata; VPS Docker Compose + Caddy setup; backup script; env template and ignore rules
- [x] Client production build succeeds; server source syntax checks pass

**Not yet live / must be done by the operator:** provision a Linux VPS with a public IP, point `krave.aetherkey.pro` DNS to it, allow ports 80/443, deploy the Docker Compose stack, retain persistent `/data`, set real secrets, configure Resend/sender and `ADMIN_EMAILS`, and run production smoke checks. The planned `krave.app` purchase is on the 16th; update DNS, Caddyfile, and `APP_URL` after purchase. PostgreSQL runtime smoke checks pass in the live preview; Docker image build itself cannot be run in this sandbox (Docker CLI is not installed).

---

## 🔴 P0 — Must fix BEFORE anyone signs up (legal / safety / security)

### 1. No 18+ enforcement on the server
- Client has `min="18"` but server does `age ? parseInt(age) : null` — accepts 12, 0, or blank.
- For a hookup app in Australia this is a legal liability (Online Safety Act, state laws).
- **Fix:** Server rejects age <18 or missing on register + profile update. Add DOB or at minimum hard age gate. ~30 min.

### 2. No Terms / Privacy / age-gate screen
- Zero legal pages. No checkbox on signup. App stores + Australian Privacy Act require them.
- **Fix:** Add `/terms`, `/privacy`, `/safety` pages + "I confirm I'm 18+ and agree to Terms" checkbox blocking signup. Can start with simple templates, get a lawyer to review later. ~2–3 hrs.

### 3. Anyone can message anyone — no match or block check
- `POST /api/messages/:userId` and socket `message:send` insert messages with **zero checks**. Blocked users can still message you. Strangers can spam.
- This defeats the whole matching model and safety promise.
- **Fix:** Require mutual match (or at least not blocked) before allowing message. Check in both REST + socket handlers. ~1 hr.

### 4. Reports go nowhere — no admin/moderation view
- `POST /api/report` writes to DB, but there is **no endpoint or UI to read reports**. The "our team will review this" alert is currently false.
- No photo moderation / NSFW scanning either — anyone can upload explicit photos.
- **Fix (minimum for launch):** Simple admin login + list reports + ban user + delete photo. Full NSFW AI scanning is P2. ~4–6 hrs.

### 5. No password reset, no email verification
- No email system at all. Forget your password = locked out forever. Fake emails = spam accounts.
- **Fix:** Add Resend/SendGrid + `POST /api/auth/forgot` + reset token flow. Email verification can be P1 if you move fast, but password reset is P0 for support load. ~4 hrs + email provider setup.

### 6. Demo account + fake profiles will go live
- Login screen has a "▶ Try the demo account" button with hardcoded `demo@krave.app / demo1234`.
- `SEED_ON_EMPTY=true` seeds 11 fake users (Maya, Jack… all `password123`) on first boot.
- Real users will see fake profiles and the demo login is a backdoor.
- **Fix:** Hide demo button in production (`import.meta.env.PROD` check), set `SEED_ON_EMPTY=false` after first test, delete seed users before advertising. ~30 min.

### 7. "Show me" preference is broken on signup
- `AuthScreen` form state has no `show_me` key, so the `<select value={form.show_me}>` is uncontrolled (always blank).
- Server `POST /api/auth/register` doesn't even read `show_me` — it always defaults to `everyone`.
- **Fix:** Add `show_me` to form state + send it + accept it server-side. ~20 min.

### 8. No account deletion
- Only "Log out" exists. Australian Privacy Act + app store rules require delete-my-data.
- **Fix:** `DELETE /api/me` — delete user, photos (files + rows), likes, messages, blocks. Add confirm modal in Profile. ~2 hrs.

### 9. Missing `.env.example` + `.gitignore` (repo hygiene / secret leak risk)
- README says `cp .env.example .env` but the file doesn't exist.
- No `.gitignore` — risk committing `.env`, `krave.db`, `.jwt-dev-secret`, `node_modules/`. `client/dist/` is committed (should be built in Docker, not stored).
- **Fix:** Add both files. ~10 min.

---

## 🟠 P1 — Needed BEFORE you advertise on Skout

### 10. No public landing page — Skout users hit a login wall
- Clicking your Skout ad lands on login/signup with no explanation of what KRAVE is or why to switch.
- **Fix:** Public `/` landing (when logged out): hero, "Skout is shutting down — meet people nearby on KRAVE", install button, screenshots. Logged-in users go straight to Discover. ~3–4 hrs. **This is your ad destination.**

### 11. Domain and share link polish
- Temporary domain: `krave.aetherkey.pro`; `krave.app` planned for purchase on the 16th.
- Point the temporary domain to the VPS and keep Caddy configured for it. After purchase, point `krave.app` to the same VPS and update the Caddyfile and `APP_URL`.
- OG metadata and PWA icons are now present.

### 12. PWA is half-built — can't install properly on Android/iOS
- Manifest only lists 1024px icon (Android needs 192 + 512), no service worker (no offline, no install prompt), no `apple-touch-icon`.
- Skout users on mobile need "Add to Home Screen" to feel like an app.
- **Fix:** Add 192/512 icons, simple service worker (cache shell), iOS meta tags. ~2 hrs.

### 13. Self-hosted deployment
- Docker Compose runs the KRAVE+Postgres app image and Caddy HTTPS proxy on a Linux VPS. The app port is internal to the Compose network.
- Mount persistent storage at `/data`; open ports 80/443 and ensure DNS points to the VPS before Caddy issues certificates.
- Deploy and verify `/api/health`; keep an off-server database backup.

### 14. Security hardening
- `app.use(cors())` — wide open to any origin. Lock to your domain in prod.
- Token sent in URL query string (`?token=…`) — leaks into server logs / browser history. Keep header/cookie only.
- No `helmet` / CSP / security headers. Cookie token not `httpOnly`/`Secure`.
- **Fix:** Restrict CORS, drop query-token, add `helmet`, set secure cookies. ~2 hrs.

### 15. Backups
- The bundled PostgreSQL cluster and uploads are stored on persistent `/data`; the volume is not itself a backup.
- **Fix:** `scripts/backup.sh` dumps PostgreSQL via Compose. Schedule nightly, retain off-host copies, and test restore before public launch.

---

## 🟡 P2 — Scale / polish (after launch, don't block Skout ads)

| Item | Why it matters | Effort |
|---|---|---|
| **Push notifications** (Web Push) | Users won't know they matched/messaged unless app is open. Retention killer. | 1–2 days |
| **Object storage** (S3/Cloudinary) | Local disk works with volume, but no CDN, no EXIF stripping (GPS in photos leaks location). | ½ day |
| **Discover/Search performance** | Both do `SELECT * FROM users` + filter in JS + N+1 photo queries. Fine at 100 users, melts at 10k. Needs SQL filtering + pagination. | ½–1 day |
| **Photo verification / selfie check** | Reduces catfish, builds trust. | 2–5 days (or use a provider) |
| **NSFW AI scanning** | Auto-flag explicit photos before they go live. | Provider integration |
| **Redis for Socket.io** | Only needed with 2+ app instances. Single instance is fine to start. | ½ day |
| **Analytics + crash reporting** (PostHog/Sentry) | Flying blind without it. | 2 hrs |
| **Real tests in repo** | README claims Playwright suite but none is committed. Only `db-check.js` smoke test exists. | Ongoing |
| **GPS location** (not just suburb dropdown) | Currently suburb → fixed lat/lng. Real GPS = accurate distances. | ½ day |
| **In-app "invite from Skout" flow** | Deep link / referral code so Skout users can bring friends. | ½ day |

---

## 🚀 Public URL deployment (self-hosted VPS)

1. Provision a Linux VPS with public IPv4 (2 GB RAM recommended); install Docker Engine + Compose.
2. Point `krave.aetherkey.pro` A record to the VPS and allow inbound TCP 80/443.
3. Clone this repository, set `JWT_SECRET`, `POSTGRES_PASSWORD`, `APP_URL=https://krave.aetherkey.pro`, and keep `SEED_ON_EMPTY=false` in `.env`.
4. Run `docker compose up -d --build`; Caddy requests/renews HTTPS certificates automatically.
5. Mount/preserve `/data`, verify `https://krave.aetherkey.pro/api/health`, then perform account/match/chat/deletion checks.
6. On the 16th after purchasing `krave.app`, point its DNS to the VPS and add the domain in `Caddyfile`; update `APP_URL` and redeploy.

## 📅 5-day sprint to Skout shutdown (13 → 18 Dec)

| Day | Do this |
|---|---|
| **13 Dec (today)** | Prepare self-hosted VPS + DNS for `krave.aetherkey.pro`, deploy and test signup/swipe/chat |
| **14 Dec** | Fix P0 #1, #3, #6, #7, #9 (age gate, match-required messaging, hide demo, show_me bug, env/gitignore) — ~3 hrs |
| **15 Dec** | Fix P0 #2, #8 + P1 #10 (Terms/Privacy/18+ checkbox, account deletion, landing page) — ~5 hrs |
| **16 Dec** | Fix P0 #4, #5 (minimal admin report view, password reset via Resend) + P1 #12, #14 (PWA icons/SW, CORS/helmet) — ~6 hrs |
| **17 Dec** | Point purchased `krave.app` DNS, test on real phones, verify persistent storage/backups and `/api/health` |
| **18 Dec** | Skout goes offline — you're already live. Post your KRAVE profile + ad on Skout *before* the 18th (see below) |

> ⚠️ **Advertise BEFORE the 18th, not after.** Skout users need to see your link while Skout is still up. Create a KRAVE profile on Skout now, put the URL in your bio, post in groups/chats: *"Skout is shutting down 18 Dec — I've moved to KRAVE [link], same nearby people, install to home screen."* Check Skout's ToS on competitor ads — profile bio + group posts are safer than paid ads.

---

## 🧰 Remaining operator-side launch tasks

Provision the VPS, configure DNS and secrets, mount persistent storage, set up Resend, verify backups/restores, and run a real-phone end-to-end smoke test. The repository contains the Docker Compose + Caddy deployment configuration; the app can be deployed once the VPS public IP is available.
