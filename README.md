# KRAVE — Hookup, Party, Play!

Location-based social app — profiles, photo galleries, nearby discovery, matching, real-time chat, and safety tools.

**Stack:** React 18 + Vite · Node.js + Express + Socket.io · **PostgreSQL bundled in the production Docker image** (SQLite only for local dev) · JWT + bcrypt · Docker

## Source availability and license

KRAVE's source is available for public inspection so people can review the application code and our approach to handling information. It is **not open source**: the custom [Source Review License](LICENSE) permits private review only and prohibits reuse, modification, redistribution, and production or competing use without written permission. Third-party components remain under their own licenses.

Publishing source code is not itself a security or privacy certification, and this repository does not contain member data or production credentials. See the [Privacy Policy](https://kraveapp.date/privacy) for KRAVE's stated data practices.

---

## 🚀 Public deployment — self-hosted VPS + your domain

KRAVE is configured for a Linux VPS. Cloudflare provides DNS/edge delivery and R2 image storage; the Worker quick-deploy wizard is not compatible with this Express/Socket.IO + bundled PostgreSQL Docker image. The production image contains the app and its PostgreSQL server; **Caddy** runs as a small companion container to issue and renew HTTPS certificates.

### Primary domain: `kraveapp.date`

1. Use a Linux VPS with a public IPv4 address (2 GB RAM recommended). Install Docker Engine and the Docker Compose plugin.
2. In Cloudflare DNS, point the apex `@` **A record** for `kraveapp.date` to the VPS IPv4. Add `www` only if you want that hostname too. Start with DNS-only while Caddy obtains its certificate; allow inbound TCP ports **80 and 443** on the VPS firewall.
3. Create a public profile-image Cloudflare R2 bucket (for example `krave-profile-images`) and attach `images.kraveapp.date` as its custom domain. Create a second R2 bucket for private media (for example `krave-private-media`); keep it private, do not attach a custom domain, and grant the server token access to both buckets. Never expose R2 credentials in frontend code.
4. Clone the repository/production branch on the VPS, then configure and start the stack:

   ```bash
   git clone https://github.com/iPwntUNetwork/Krave-App.git krave
   cd krave
   cp .env.example .env
   nano .env  # set strong secrets, Resend, ADMIN_EMAILS, and R2 credentials/config
   docker compose up -d --build
   docker compose logs -f app caddy
   ```

   Keep `DATABASE_URL` blank to use PostgreSQL bundled in the app image; keep `SEED_ON_EMPTY=false`. Set `STORAGE_DRIVER=r2`, `R2_BUCKET`, `R2_PUBLIC_URL=https://images.kraveapp.date`, and `R2_PRIVATE_BUCKET` to the second non-public bucket. The Compose stack publishes only Caddy's 80/443 ports; the app/Postgres port is private to the Compose network. Production startup refuses to use local disk for profile images. Notification channel preferences and optional browser push setup are documented in [`docs/push-notifications.md`](docs/push-notifications.md); in-app alerts work while members are connected.
5. Set Cloudflare SSL/TLS mode to **Full (strict)** after Caddy has a valid origin certificate. Verify `https://kraveapp.date/api/health` reports PostgreSQL and `storage: "r2"`; verify a test image loads from `https://images.kraveapp.date`.

   ```bash
   dig +short kraveapp.date
   curl -Iv https://kraveapp.date/api/health   # TLS certificate validation + HTTP response
   curl -fsS https://kraveapp.date/api/health
   docker compose logs --tail=100 caddy app
   ```

The Compose named volume `krave_data` holds the PostgreSQL cluster and any legacy local uploads. The app and PostgreSQL server use the `Australia/Melbourne` timezone; timestamps remain stored as instants and are formatted for users in Melbourne time where needed. The public R2 bucket stores profile photos; the separate private R2 bucket stores match-only photos and chat attachments and must remain non-public. Back up PostgreSQL and both R2 buckets appropriately; a Docker volume alone is not a backup.

### Operations

```bash
docker compose ps
docker compose logs --tail=100 app caddy
curl -fsS https://kraveapp.date/api/health
BACKUP_DIR=/backups ./scripts/backup.sh
```

### Uptime checks and logs

The app container has a Docker health check, and `/api/health` returns database/storage status. After DNS and HTTPS are live, configure an external uptime monitor (for example UptimeRobot or a self-hosted Uptime Kuma) to request `https://kraveapp.date/api/health` every 1–5 minutes and alert if it is not HTTP 200. This workspace cannot configure an external monitor or verify the public host before VPS deployment.

Caddy access logs and application warnings/errors are available with `docker compose logs --tail=100 app caddy`. Use `docker compose ps` to check container health; logs are written to container stdout/stderr and should be rotated/retained by the VPS logging setup.

### Abuse protection

Signup, login, Google auth and password-reset endpoints share an in-memory limit of 30 attempts per IP per 15 minutes. Email-verification resends are limited to 3 per IP and per email address per hour. Reports and support submissions have additional limits. Each account can make 25 new swipes in a rolling 24-hour window by default; set `SWIPE_LIMIT` to change it. Users can send 3 messages to people they have not matched with per rolling 24 hours; a mutual match unlocks unlimited messaging. These quotas are enforced by PostgreSQL and the in-process burst limits are intended for the single-instance VPS deployment, not a multi-instance cluster.

New email/password accounts cannot log in until they click a single-use verification link sent through Resend; the link expires after 24 hours. Users can request a fresh link on the signup confirmation screen or after a blocked login. Google sign-ins rely on Google's verified-email claim. Existing email/password accounts without a verification timestamp must verify once; they can request a link after their first blocked login.

Passwords are checked in memory and stored only as salted bcrypt hashes (cost 12); request logging does not record request bodies. Password-reset updates also write a bcrypt hash, never the submitted password. Seed accounts receive random throwaway credentials and only their hashes are persisted. Passwordless demo login is available only when the non-production demo runner explicitly enables it. Members can also register up to ten discoverable WebAuthn passkeys in Profile and use one for passwordless sign-in; existing email/password and linked Google sign-in methods remain available. Passkey credential public keys, counters, and device labels are stored server-side, while expiring, single-use challenges protect registration and authentication. Registration/removal requires a session issued within the past 15 minutes. Email verification, age, and suspension checks still apply to passkey sign-in.

## 💻 Run locally

Run a clean local demo backed by PostgreSQL:

```bash
cd server && npm install && npm run demo
# open http://localhost:3000 and create an account
```

The demo script starts a local PostgreSQL cluster with no placeholder accounts by default. To opt into throwaway sample profiles and the development-only **Try the demo account** button, run `SEED_ON_EMPTY=true npm run demo`. Local database and uploads are stored in ignored `server/.demo-postgres/` and `server/.demo-uploads/` folders. This runner uses the development-only `embedded-postgres` package; the production Docker image bundles PostgreSQL from the OS packages.

For lightweight backend development without PostgreSQL, run `npm start` with `NODE_ENV=development` and no `DATABASE_URL` (uses SQLite). To run against external Postgres, set `DATABASE_URL` and `DATABASE_SSL=false`.

---

## ⚙️ Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | *(unset in bundled Docker mode)* | Optional external Postgres URL. The Docker entrypoint supplies an internal URL when using its bundled server. |
| `DATABASE_SSL` | `true` | Set `false` for local/Docker Postgres. |
| `JWT_SECRET` | dev-only file | **Required in production.** Signs login tokens. |
| `GOOGLE_CLIENT_ID` | *(unset)* | Public Google OAuth Web Client ID. When set, shows "Continue with Google". Add your site URL as an authorized JavaScript origin in Google Cloud. |
| `ADMIN_EMAILS` | *(unset)* | Comma-separated account emails allowed into the moderation console. Set this before deployment; admins sign in with those accounts. |
| `RESEND_API_KEY` | *(unset)* | Required in production for verification/password-reset email; also powers optional member email alerts when enabled in Profile. |
| `EMAIL_FROM` | *(unset)* | Sender address/name on a verified Resend domain. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | *(unset)* | Optional Web Push VAPID key pair. Keep the private key secret and stable. |
| `VAPID_SUBJECT` | `https://kraveapp.date/support` | Contact URI included with Web Push requests. |
| `LIVEKIT_URL` | *(unset)* | WebSocket URL for the managed LiveKit service (`wss://...`). Live video is disabled unless all three LiveKit values are set. |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | *(unset)* | Server-only LiveKit credentials used to create short-lived host/viewer room tokens. Keep the secret private. |
| `APP_URL` | `https://kraveapp.date` | Public base URL used in account-verification/password-reset links and as the default WebAuthn origin/RP host. |
| `WEBAUTHN_RP_ID` | hostname from `APP_URL` | Optional WebAuthn relying-party ID; set only to the app hostname (for example `kraveapp.date`, no scheme/path). |
| `WEBAUTHN_ORIGINS` | origin from `APP_URL` | Optional comma-separated exact WebAuthn origins for intentionally supported app origins. |
| `SWIPE_LIMIT` | `25` | New swipes allowed per account in a rolling 24-hour period. |
| `PORT` | `3000` | Internal app port, proxied by Caddy in the VPS Compose setup. |
| `SEED_ON_EMPTY` | `false` | Seed fake users only in a throwaway test database. |
| `UPLOADS_DIR` | `server/public/uploads` | Legacy/local upload directory. R2 is required in production. |
| `STORAGE_DRIVER` | local in dev, R2 in production | `r2` stores profile images in Cloudflare R2. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | *(unset)* | Server-only R2 credentials; scope the token to the image bucket. |
| `R2_BUCKET` | *(unset)* | Public profile-image R2 bucket name (e.g. `krave-profile-images`). |
| `R2_PUBLIC_URL` | *(unset)* | HTTPS custom domain for public profile images (e.g. `https://images.kraveapp.date`). |
| `R2_PRIVATE_BUCKET` | *(unset)* | Separate private R2 bucket for match-only photos and chat images. **Do not make it public or attach a custom domain.** Private media features stay disabled until configured. |
| `DATA_DIR` | `server/` | Where the SQLite file lives (SQLite mode only). |
| `MAX_PHOTOS` | `6` | Photos per profile. |

### Google sign-in (optional, disabled by default)

Google sign-in is currently **off**. To enable it:

1. Google Cloud Console → **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**.
2. Add **Authorized JavaScript origins**: `https://kraveapp.date` (add `http://localhost:5173` for local dev). No redirect URI is needed for the ID-token button flow.
3. Set `GOOGLE_CLIENT_ID=<your client id>` and `GOOGLE_AUTH_ENABLED=true` in `.env`, then run `docker compose up -d`.
4. New Google users complete the 18+ age, gender, location and Terms step before their account is created.

### Host-only live broadcasts

KRAVE Live uses a managed LiveKit service for real-time camera/microphone delivery; the KRAVE VPS handles authorization, sessions, and moderation, not media. The feature remains off until `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` are configured. Setup and safety details: [`docs/live-streaming.md`](docs/live-streaming.md).

### Moderation console

Set `ADMIN_EMAILS=admin1@example.com,admin2@example.com` in the VPS `.env`. Each admin must sign in with a matching KRAVE account; the Profile page then shows **Moderation console**. It contains open/reviewed reports, a paginated account directory plus member search, selected-user details and presence, deletion-only name/bio moderation (removed text is replaced with `[content removed]`), selected photo review/removal, temporary or permanent suspension, AI profile-account setup (active profiles can generate replies when an OpenAI-compatible provider is configured; automated swipes are disabled), active live-session review/termination, and the support/privacy inbox. Personal addresses, passwords, and IP addresses are not exposed in the account detail view or account directory API. See `docs/managed-ai-profiles.md` for AI reply setup and data handling. Temporary suspensions expire automatically; lifting a suspension revokes sessions and the member must sign in again. Monitor the support inbox manually because requests do not send email notifications.

**Production requires PostgreSQL.** In the Docker image, the entrypoint starts the bundled PostgreSQL server and sets `DATABASE_URL` internally. To use an external PostgreSQL instead, set `DATABASE_URL` explicitly. The server refuses to start in `NODE_ENV=production` without a URL, rather than silently creating a local SQLite database. SQLite remains available only for local development when `NODE_ENV` is not `production` and `DATABASE_URL` is unset.

---

## 🧪 Tests

Available automated checks are a database connectivity/schema smoke test and a server syntax check:

```bash
cd server && npm run test:db
node --check index.js
```

There is currently no committed Playwright/browser suite. Signup, matching/chat, moderation, account deletion, PWA installation, and email delivery still need end-to-end checks before public launch.

---

## Features

- **Auth** — email/password with bcrypt and mandatory email verification, passkey registration/passwordless sign-in, 24-hour single-use confirmation links, verified Google sign-in, and JWT sessions (7 days)
- **Profiles & privacy** — name, age, gender, bio, interests, suburb, GPS, **"Show me"** preference (everyone / women / men / non-binary), hide from Discover/Search (existing matches and chats stay available), and self-service account/data deletion
- **Photo galleries** — up to 6 public profile photos plus 2 private photos visible only to mutual matches; profile images use the public R2 CDN while private images are stored in a separate non-public R2 bucket and served through authenticated, authorization-checked endpoints
- **Discovery** — swipeable deck sorted by distance, distance + age filters, drag or tap, undo-friendly
- **Nearby** — dedicated distance-sorted profile grid at `/discover/nearby`, with adjustable radius and direct profile actions
- **Search** — browse: text search (name, bio, suburb, interests), interest chips with shared-interest highlighting, distance/age/online filters, nearest/active/newest sorting, tappable profile sheets
- **Matching** — mutual likes trigger an animated match celebration with confetti, profile view, and chat actions
- **Likes you** — blurred count teaser; liker identities are not sent to the client until a future premium entitlement is available
- **Chat** — real-time text and image messages, typing indicators, unread badges, in-app alerts, optional browser push and email alerts; remove individual messages or clear a conversation from your inbox without deleting the other person’s copy; images are privately stored and accessible only to conversation participants; 3 free messages to unmatched people per rolling 24 hours, then mutual match required for more
- **Chat rooms** — join the public Melbourne Lounge or create a room and chat live with other members who join; room messages are retained and visible to room members
- **Presence** — "Active now" indicators tracked live over sockets
- **Safety** — report with reasons, block severs matches/conversations both ways
- **PWA** — installable to home screen with the KRAVE icon

---

## API

| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/register` | Rate-limited (30 / 15 min) |
| POST | `/api/auth/login` | Rate-limited |
| GET | `/api/health` | Returns engine + DB health |
| GET / PUT / DELETE | `/api/me` | Get/update profile visibility and preferences; includes the current unmatched-message allowance; DELETE removes the authenticated user's account and associated data |
| POST / DELETE / PUT | `/api/me/photos` | Add / remove / reorder public gallery |
| GET / POST | `/api/me/private-photos` | List/upload up to 2 private photos |
| DELETE | `/api/me/private-photos/:photoId` | Remove a private photo |
| GET | `/api/private-photos/:photoId` | Owner or mutual-match authorized private image delivery |
| GET | `/api/users/:id` | Public profile |
| GET | `/api/discover` | `?maxDistance&minAge&maxAge` |
| POST | `/api/swipe` | `{ userId, type: 'like'\|'pass' }` |
| POST | `/api/unlike` | Undo a swipe |
| GET | `/api/likes` | Count-only likes teaser; identities are withheld until premium access exists |
| GET | `/api/search` | Browse/search users: `?q&distance&minAge&maxAge&interests&sort&online` |
| GET | `/api/nearby` | Distance-sorted browse: `?distance&minAge&maxAge` |
| GET | `/api/interests` | Most popular interests (for filter chips) |
| GET | `/api/matches` | Mutual matches and intro conversations + unread counts |
| GET / POST | `/api/messages/:userId` | Load or send a chat; unmatched sends are capped at 3 per rolling 24 hours until mutual match |
| POST | `/api/messages/:userId/image` | Send a private image attachment with an optional caption |
| GET | `/api/message-images/:messageId` | Deliver an attachment only to its conversation participants |
| POST | `/api/auth/forgot`, `/api/auth/reset` | Password reset flow |
| POST | `/api/auth/passkey/options`, `/api/auth/passkey/verify` | Passwordless passkey sign-in |
| GET | `/api/passkeys` | List the signed-in member’s saved passkeys |
| POST | `/api/passkeys/registration/options`, `/api/passkeys/registration/verify` | Register a passkey (requires recent sign-in) |
| DELETE | `/api/passkeys` | Remove one of the signed-in member’s passkeys (requires recent sign-in) |
| DELETE | `/api/me` | Delete account and associated data |
| POST | `/api/support` | Public, rate-limited privacy/support request form |
| GET / POST / DELETE | `/api/admin/support-requests` | Admin-only inbox, resolve and delete requests |
| GET / POST / DELETE / PATCH | `/api/admin/reports` and `/api/admin/users/:id/profile-text` | Admin-only report review, name/bio editing, photo moderation and ban controls |
| POST | `/api/block`, `/api/report` | Safety; new reports alert admins through their selected channels |
| GET / PUT | `/api/notification-preferences` | Read/update in-app and email alert preferences |
| GET | `/api/push/config`, `/api/push/status` | Authenticated Web Push availability and subscription status |
| POST / DELETE | `/api/push/subscribe` | Add or remove the current device's push subscription |

Realtime: `message:send`, `message:new`, `typing`, `match:new`, `presence`, `admin:report:new`. In-app alerts are configurable, email alerts are opt-in and throttled, and browser/device push requires opt-in and VAPID configuration. See [`docs/push-notifications.md`](docs/push-notifications.md).

---

## Production checklist (already done)

- ✅ Postgres adapter with automatic schema bootstrap
- ✅ JWT secret required in production (fails fast if missing)
- ✅ Rate limiting on auth + write endpoints
- ✅ Graceful shutdown (SIGTERM) — safe for container restarts
- ✅ Request logging (quiet in prod, errors always logged)
- ✅ `SEED_ON_EMPTY` opt-in test seeding (disabled for public launches)
- ✅ Multi-stage Dockerfile (~slim final image)
- ✅ Health endpoint reports PostgreSQL and selected image-storage driver
- ✅ Production photo uploads use Cloudflare R2; custom domain serves cached public images
- ✅ Hashed static assets use immutable cache headers; HTML remains no-cache
- ✅ Bind `0.0.0.0` + `trust proxy` for reverse proxies

## Before you scale

1. **Photo moderation & verification** — automated NSFW scanning and selfie verification
2. **Redis adapter** for Socket.io when running multiple app instances
3. **Production email deliverability** — account verification and password reset use Resend; confirm delivery, inbox placement, and sender-domain configuration.
4. **Legal review** — 18+ terms and privacy policy should be reviewed for launch

---

## 🚨 Public launch runbook

Use `https://kraveapp.date` as the app domain and `https://images.kraveapp.date` as the public profile-image domain. Set separate strong `JWT_SECRET` and `POSTGRES_PASSWORD` values, `APP_URL=https://kraveapp.date`, `STORAGE_DRIVER=r2`, both R2 bucket names (including `R2_PRIVATE_BUCKET`), R2 credentials/custom domain, Resend credentials and `ADMIN_EMAILS`. Keep `SEED_ON_EMPTY=false` and mount persistent `/data` for PostgreSQL. Caddy obtains the app's HTTPS certificate after DNS points to the VPS and ports 80/443 are reachable.

Before advertising: test age/legal signup gates, profile images uploading to and loading from R2, private photos and message images against the non-public private bucket, matching/chat access controls, password reset email, report/photo moderation, support inbox monitoring, account deletion, backups/restores, and PWA install on real phones. Public profile-photo objects remain accessible through the custom domain; private photos/chat attachments must be in the separate bucket with no public domain, and are only served by authorization-checked endpoints. Keep nightly PostgreSQL backups off the VPS; `/data` volume persistence is not a backup.
