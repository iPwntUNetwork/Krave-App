# KRAVE PostgreSQL hosting

## Current setup

- **Production Docker image:** Node/Express app plus a PostgreSQL server in the same image/container.
- **Persistence:** Mount a persistent volume at `/data` for the PostgreSQL cluster at `/data/postgres`. New production profile images live in Cloudflare R2; `/data/uploads` remains for legacy/local files.
- **Connection:** The container entrypoint starts PostgreSQL on loopback and sets `DATABASE_URL` for the app. PostgreSQL's port is not published externally.
- **Local development:** `cd server && npm run demo` launches a seeded PostgreSQL demo. `npm start` with `NODE_ENV=development` and no `DATABASE_URL` uses SQLite for lightweight work.
- **External PostgreSQL:** Set `DATABASE_URL` to bypass the bundled process and use an external PostgreSQL service. Set `DATABASE_SSL` to match that provider.

The bundled image is designed for a single app instance. To scale horizontally or reduce database operations you own, use managed PostgreSQL by setting an external `DATABASE_URL` and configure the provider's backups. Do not run multiple app instances against separate bundled clusters.

## Self-hosted Docker deployment

Set:

- `JWT_SECRET` — random secret, e.g. `openssl rand -hex 32`.
- `POSTGRES_PASSWORD` — random password for the bundled database, e.g. `openssl rand -hex 32`.
- `SEED_ON_EMPTY=false` for a public deployment.
- `STORAGE_DRIVER=r2` and `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL` for production image storage. Use a bucket-scoped API token and the `images.kraveapp.date` R2 custom domain.

The Compose file creates and mounts a persistent named volume at `/data`. Verify it is retained across updates before accepting users. The app intentionally fails to start in production if no PostgreSQL connection is configured. When using the bundled database, the entrypoint provides that connection internally. When using an external database, provide `DATABASE_URL` yourself.

Compose quick start:

```bash
cp .env.example .env
# Set JWT_SECRET and POSTGRES_PASSWORD
docker compose up -d --build
curl https://kraveapp.date/api/health
```

Expected health response includes `"engine":"postgres"` and `"storage":"r2"`. R2 setup and image-cache behavior are documented in [cloudflare-r2.md](cloudflare-r2.md).

## Backups and recovery

Volume persistence protects data across container redeploys but is not a backup. On the VPS, schedule `scripts/backup.sh` and copy the resulting SQL dump off-server (for example, to separate backup storage). Rehearse restoring a dump into a fresh PostgreSQL cluster before launch; do not rely only on the volume that stores the live database.

## Important migration note

Changing from an existing SQLite database or external PostgreSQL instance to the bundled cluster does **not** automatically copy records. Export/import data separately before switching `DATABASE_URL` if existing accounts, messages, or reports need to be retained. The demo runner seeds sample data only into an empty local development database; do not run it against production.
