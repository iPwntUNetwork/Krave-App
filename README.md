# KRAVE — Hookups • Party • Play

Location-based social app — profiles, photo galleries, nearby discovery, matching, real-time chat, and safety tools. Built for Australia, launching in Melbourne first.

**Stack:** React 18 + Vite · Node.js + Express + Socket.io · **PostgreSQL bundled in the production Docker image** (SQLite only for local dev) · JWT + bcrypt · Docker

---

## 🚀 Public deployment — self-hosted VPS + your domain

KRAVE is configured for a Linux VPS. The production image contains the app and its PostgreSQL server; **Caddy** runs as a small companion container to issue and renew HTTPS certificates.

### Current temporary domain: `krave.aetherkey.pro`

1. Use a Linux VPS with a public IPv4 address (2 GB RAM recommended). Install Docker Engine and the Docker Compose plugin.
2. In your DNS control panel, point an **A record** for `krave.aetherkey.pro` to the VPS IPv4. Add an AAAA record only if the VPS has working public IPv6.
3. Allow inbound TCP ports **80 and 443** in the VPS firewall/security group.
4. Clone the repository/production branch on the VPS, then configure and start the stack:

   ```bash
   git clone https://github.com/iPwntUNetwork/Krave-App.git krave
   cd krave
   cp .env.example .env
   nano .env  # set separate strong JWT_SECRET/POSTGRES_PASSWORD values, Resend key + verified sender, and ADMIN_EMAILS
   docker compose up -d --build
   docker compose logs -f app caddy
   ```

   Keep `DATABASE_URL` blank to use the PostgreSQL server bundled in the app image; leave `SEED_ON_EMPTY=false` for production. The Compose stack publishes only Caddy's 80/443 ports; the app/Postgres port is private to the Compose network.
5. Confirm `APP_URL=https://krave.aetherkey.pro` in `.env`, then verify `https://krave.aetherkey.pro/api/health` returns `"engine":"postgres"`.

The Compose named volume `krave_data` holds both the database cluster and uploaded photos. Back it up separately and keep an off-server SQL dump; a Docker volume alone is not a backup.

### Domain change on the 16th

After purchasing `krave.app`, point its DNS A (and valid AAAA, if available) record to the same VPS. Update `Caddyfile` to serve `krave.app` (or list both domains to keep the temporary address working), set `APP_URL=https://krave.app` in `.env`, and apply with `docker compose up -d`. Caddy will request HTTPS automatically after DNS has propagated and ports 80/443 are reachable.

### Operations

```bash
docker compose ps
docker compose logs --tail=100 app caddy
curl -fsS https://krave.aetherkey.pro/api/health
BACKUP_DIR=/backups ./scripts/backup.sh
```

## 💻 Run locally

To get a realistic seeded demo backed by PostgreSQL (sample account: `demo@krave.app` / `demo1234`):

```bash
cd server && npm install && npm run demo
# open http://localhost:3000
```

The demo script starts a local PostgreSQL cluster, creates the schema and sample profiles on an empty database, and runs the app. It stores local demo state in ignored `server/.demo-postgres/` and `server/.demo-uploads/` folders. This demo runner uses the development-only `embedded-postgres` package; the production Docker image bundles PostgreSQL from the OS packages.

For lightweight backend development without PostgreSQL, run `npm start` with `NODE_ENV=development` and no `DATABASE_URL` (uses SQLite). To run against external Postgres, set `DATABASE_URL` and `DATABASE_SSL=false`.

---

## ⚙️ Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | *(unset in bundled Docker mode)* | Optional external Postgres URL. The Docker entrypoint supplies an internal URL when using its bundled server. |
| `DATABASE_SSL` | `true` | Set `false` for local/Docker Postgres. |
| `JWT_SECRET` | dev-only file | **Required in production.** Signs login tokens. |
| `GOOGLE_CLIENT_ID` | *(unset)* | Public Google OAuth Web Client ID. When set, shows "Continue with Google". Add your site URL as an authorized JavaScript origin in Google Cloud. |
| `PORT` | `3000` | Internal app port, proxied by Caddy in the VPS Compose setup. |
| `SEED_ON_EMPTY` | `false` | Seed fake users only in a throwaway test database. |
| `UPLOADS_DIR` | `server/public/uploads` | Where profile photos are written. Use a volume path in production. |
| `DATA_DIR` | `server/` | Where the SQLite file lives (SQLite mode only). |
| `MAX_PHOTOS` | `6` | Photos per profile. |

### Google sign-in (optional, disabled by default)

Google sign-in is currently **off**. To enable it:

1. Google Cloud Console → **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**.
2. Add **Authorized JavaScript origins**: `https://krave.aetherkey.pro` (add `http://localhost:5173` for local dev). No redirect URI is needed for the ID-token button flow.
3. Set `GOOGLE_CLIENT_ID=<your client id>` and `GOOGLE_AUTH_ENABLED=true` in `.env`, then run `docker compose up -d`.
4. New Google users complete the 18+ age, gender, location and Terms step before their account is created.

### Local-first launch

KRAVE is Australia-wide, but signups are focused on the launch city for now. `MELBOURNE_ONLY=true` (default) rejects signups and profile updates outside Greater Melbourne and biases location lookups to Melbourne. Set `MELBOURNE_ONLY=false` to open it up to the rest of Australia.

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

- **Auth** — email/password with bcrypt, JWT sessions (30 days), bearer token passed in the Authorization header
- **Profiles** — name, age, gender, bio, interests, suburb, GPS; **"Show me"** preference (everyone / women / men / non-binary)
- **Photo galleries** — up to 6 photos per profile, client-side resizing, set-main, delete, tap-through carousels with progress dots
- **Discovery** — swipeable deck sorted by distance, distance + age filters, drag or tap, undo-friendly
- **Search** — browse: text search (name, bio, suburb, interests), interest chips with shared-interest highlighting, distance/age/online filters, nearest/active/newest sorting, tappable profile sheets
- **Matching** — mutual likes trigger an animated match celebration with confetti, profile view, and chat actions
- **Likes you** — dedicated screen with one-tap like-back
- **Chat** — real-time messaging, typing indicators, unread badges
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
| GET / PUT | `/api/me` | Profile; PUT for updates incl. `show_me` |
| POST / DELETE / PUT | `/api/me/photos` | Add / remove / reorder gallery |
| GET | `/api/users/:id` | Public profile |
| GET | `/api/discover` | `?maxDistance&minAge&maxAge` |
| POST | `/api/swipe` | `{ userId, type: 'like'\|'pass' }` |
| POST | `/api/unlike` | Undo a swipe |
| GET | `/api/likes` | Who liked you |
| GET | `/api/search` | Browse/search users: `?q&distance&minAge&maxAge&interests&sort&online` |
| GET | `/api/interests` | Most popular interests (for filter chips) |
| GET | `/api/matches` | Matches + unread counts |
| GET / POST | `/api/messages/:userId` | Matched conversation / send |
| POST | `/api/auth/forgot`, `/api/auth/reset` | Password reset flow |
| DELETE | `/api/me` | Delete account and associated data |
| POST | `/api/support` | Public, rate-limited privacy/support request form |
| GET / POST / DELETE | `/api/admin/support-requests` | Admin-only inbox, resolve and delete requests |
| GET / POST / DELETE | `/api/admin/reports` and moderation routes | Admin-only report review, photo moderation and ban controls |
| POST | `/api/block`, `/api/report` | Safety |

Realtime: `message:send`, `message:new`, `typing`, `match:new`, `presence`.

---

## Production checklist (already done)

- ✅ Postgres adapter with automatic schema bootstrap
- ✅ JWT secret required in production (fails fast if missing)
- ✅ Rate limiting on auth + write endpoints
- ✅ Graceful shutdown (SIGTERM) — safe for container restarts
- ✅ Request logging (quiet in prod, errors always logged)
- ✅ `SEED_ON_EMPTY` opt-in test seeding (disabled for public launches)
- ✅ Multi-stage Dockerfile (~slim final image)
- ✅ Health endpoint with DB check
- ✅ Static assets with long cache, HTML no-cache (instant deploys)
- ✅ Bind `0.0.0.0` + `trust proxy` for reverse proxies

## Before you scale

1. **Photo moderation & verification** — NSFW scanning, selfie verification
2. **Object storage** — S3/Cloudinary instead of local disk
3. **Redis adapter** for Socket.io when running multiple app instances
4. **Email** — password reset, verification
5. **Legal** — 18+ gate, terms, privacy policy (required for app stores)

---

## 🚨 Public launch runbook

For the current temporary domain, use `https://krave.aetherkey.pro`. Set `JWT_SECRET` and `POSTGRES_PASSWORD` to separate `openssl rand -hex 32` values, keep `SEED_ON_EMPTY=false`, set `APP_URL=https://krave.aetherkey.pro`, and mount persistent `/data` on the VPS. Caddy obtains HTTPS automatically once DNS points to the server and ports 80/443 are reachable.

After buying `krave.app` on the 16th, update DNS, Caddyfile, and `APP_URL` to the new domain; retain the temporary domain as a Caddy alias if desired.

Before advertising: test signup (18+), profile viewing, matching/celebration, chat, password reset email, account deletion, report moderation, and install on a real phone. Configure Resend (`RESEND_API_KEY` and verified `EMAIL_FROM`) for email delivery. Keep nightly SQL backups off the VPS; `/data` volume persistence is not a backup.
