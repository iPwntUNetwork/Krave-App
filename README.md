# KRAVE — Hookups • Party • Play

Location-based social app — profiles, photo galleries, nearby discovery, matching, real-time chat, and safety tools. Built to replace Skout (shutting down 18 Dec 2026).

**Stack:** React 18 + Vite · Node.js + Express + Socket.io · **PostgreSQL bundled in the production Docker image** (SQLite only for local dev) · JWT + bcrypt · Docker

---

## 🚀 Deploy it live (Railway — ~5 minutes, bundled Postgres)

This is the fastest path to a public URL. The Docker image runs KRAVE and its bundled PostgreSQL server together; Railway needs one persistent volume mounted at `/data`.

### 1. Connect the GitHub repository

The project is already hosted on GitHub. In Railway, connect the `iPwntUNetwork/Krave-App` repository and deploy the active launch branch (or merge it into your production branch first).

### 2. Create the Railway project

1. Go to **[railway.app](https://railway.app)** → **New Project** → **Deploy from GitHub repo** → pick `Krave-App`.
2. Open the app service **Variables** and set:

| Variable | Value |
|---|---|
| `JWT_SECRET` | output of `openssl rand -hex 32` |
| `POSTGRES_PASSWORD` | output of `openssl rand -hex 32` |
| `SEED_ON_EMPTY` | `false` for public launch |
| `ADMIN_EMAILS` | your admin email |
| `APP_URL` | the generated Railway URL |

Leave `DATABASE_URL` unset to use the PostgreSQL server bundled in the image. Add a persistent Railway volume mounted at `/data` (**Settings → Volumes**) before launching; it stores both the database cluster and uploaded photos. Then choose **Settings → Networking → Generate Domain**.

The entrypoint initializes the PostgreSQL cluster on first boot, runs schema migrations, then starts the app. First boot can take a few minutes. Do not remove the volume or the local database will be lost.

### 3. Verify

```bash
curl https://YOUR-APP.up.railway.app/api/health
# {"ok":true,"app":"KRAVE","engine":"postgres",...}
```

Open the URL and register a real 18+ account. Do not enable demo seeding on the public database.

---

## 🐳 Deploy with bundled PostgreSQL (one Docker image/container)

If you'd rather run everything on one VPS (Hetzner/DigitalOcean ~$6/mo):

```bash
# on the server
git clone <your repo> krave && cd krave
cp .env.example .env
nano .env                       # set JWT_SECRET + POSTGRES_PASSWORD (openssl rand -hex 32/16)
docker compose up -d --build
```

The **same Docker image and container** runs the app plus PostgreSQL. PostgreSQL listens only on loopback; only the web app port is published. The `/data` volume persists the database cluster and photos. Schema migrations run automatically at startup; demo seeding is disabled in production.

Put nginx/Caddy in front for HTTPS (Caddy is two lines: `caddy reverse-proxy --from yourdomain.com --to localhost:3000`).

**Backups** (run nightly via cron):

```bash
docker compose exec -T app pg_dump -U krave krave | gzip > /backups/krave-$(date +%F).sql.gz
```

---

## ✈️ Deploy to Fly.io (Sydney region — lowest latency for Melbourne)

```bash
fly launch --no-deploy                 # creates the app from fly.toml
fly volumes create krave_data --region syd --size 1
fly secrets set JWT_SECRET=$(openssl rand -hex 32) POSTGRES_PASSWORD=$(openssl rand -hex 32)
fly deploy
```

`fly.toml` is preconfigured for Sydney, a persistent `/data` volume, and health checks. PostgreSQL runs inside the app image; do not attach a separate Fly Postgres cluster unless you also set `DATABASE_URL` to that external service.

---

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
| `PORT` | `3000` | Injected by Railway/Fly automatically. |
| `SEED_ON_EMPTY` | `false` | Seed fake users only in a throwaway test database. |
| `UPLOADS_DIR` | `server/public/uploads` | Where profile photos are written. Use a volume path in production. |
| `DATA_DIR` | `server/` | Where the SQLite file lives (SQLite mode only). |
| `MAX_PHOTOS` | `6` | Photos per profile. |

**Production requires PostgreSQL.** In the Docker image, the entrypoint starts the bundled PostgreSQL server and sets `DATABASE_URL` internally. To use an external PostgreSQL instead, set `DATABASE_URL` explicitly. The server refuses to start in `NODE_ENV=production` without a URL, rather than silently creating a local SQLite database. SQLite remains available only for local development when `NODE_ENV` is not `production` and `DATABASE_URL` is unset.

---

## 🧪 Tests

The full suite runs against **both engines**:

```bash
cd server && npm run test:db          # connectivity smoke test
node --check index.js                 # syntax
```

Browser suite (Playwright): auth flow, discovery, swiping, chat, photo gallery, carousel, likes, block/report — verified on SQLite **and** PostgreSQL 19.

---

## Features

- **Auth** — email/password with bcrypt, JWT sessions (30 days), bearer token passed in the Authorization header
- **Profiles** — name, age, gender, bio, interests, suburb, GPS; **"Show me"** preference (everyone / women / men / non-binary)
- **Photo galleries** — up to 6 photos per profile, client-side resizing, set-main, delete, tap-through carousels with progress dots
- **Discovery** — swipeable deck sorted by distance, distance + age filters, drag or tap, undo-friendly
- **Search** — Skout-style browse: text search (name, bio, suburb, interests), interest chips with shared-interest highlighting, distance/age/online filters, nearest/active/newest sorting, tappable profile sheets
- **Matching** — mutual likes create matches with a live "It's a match!" toast via Socket.io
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
| GET / POST | `/api/admin/reports` and moderation routes | Admin-only report review / ban controls |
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

## 🚨 Launch runbook (Dec 2026 — Skout shutdown 18 Dec)

**Before you advertise, set these Railway variables:**

| Variable | Value |
|---|---|
| `JWT_SECRET` | `openssl rand -hex 32` output |
| `POSTGRES_PASSWORD` | `openssl rand -hex 32` output (bundled PostgreSQL) |
| `DATABASE_URL` | leave unset to use the bundled PostgreSQL server |
| `SEED_ON_EMPTY` | `false` (only `true` for a throwaway test) |
| `ADMIN_EMAILS` | your email (e.g. `you@example.com`) — gives you the Reports admin view in Profile |
| `APP_URL` | your live URL (e.g. `https://krave.up.railway.app`) — used in password-reset emails |
| `RESEND_API_KEY` | *(optional)* Resend API key for password-reset emails. Without it, reset links are logged to server console only. |
| `EMAIL_FROM` | e.g. `KRAVE <noreply@yourdomain.com>` |
| `CORS_ORIGIN` | optional allowed origin(s) if hosting frontend separately; same-origin needs no CORS |

**Launch checklist:**
1. Deploy to Railway (steps above), add a Volume at `/data` for photos.
2. Verify `curl https://YOUR-APP/api/health` → `{"ok":true}`.
3. Register a test account (18+), swipe, match, chat — confirm strangers **cannot** message you without a match.
4. Test Forgot password → reset link (check server logs if no Resend key).
5. Log in as your `ADMIN_EMAILS` account → Profile → Reports (empty = working).
6. Test on a real phone: install via Share → Add to Home Screen.
7. **Delete seed/demo users** if you ever seeded prod (or just use a fresh Postgres).
8. Advertise on Skout **before** the 18th: KRAVE profile bio + group posts with your live URL.

**Backups:** the bundled Postgres is stored on the `/data` volume. Schedule `BACKUP_DIR=/backups ./scripts/backup.sh` nightly (the script runs `pg_dump` through Compose). Keep an off-host copy; volume persistence is not a backup.
