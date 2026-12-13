# KRAVE PostgreSQL hosting

## Current setup

- **Production Docker image:** Node/Express app plus a PostgreSQL server in the same image/container.
- **Persistence:** Mount a persistent volume at `/data`. The PostgreSQL cluster lives at `/data/postgres`; uploaded images live at `/data/uploads`.
- **Connection:** The container entrypoint starts PostgreSQL on loopback and sets `DATABASE_URL` for the app. PostgreSQL's port is not published externally.
- **Local development:** `cd server && npm run demo` launches a seeded PostgreSQL demo. `npm start` with `NODE_ENV=development` and no `DATABASE_URL` uses SQLite for lightweight work.
- **External PostgreSQL:** Set `DATABASE_URL` to bypass the bundled process and use an external PostgreSQL service. Set `DATABASE_SSL` to match that provider.

The bundled image is designed for a single app instance. To scale horizontally or reduce database operations you own, use managed PostgreSQL by setting an external `DATABASE_URL` and configure the provider's backups. Do not run multiple app instances against separate bundled clusters.

## Docker / Railway / Fly deployment

Set:

- `JWT_SECRET` — random secret, e.g. `openssl rand -hex 32`.
- `POSTGRES_PASSWORD` — random password for the bundled database, e.g. `openssl rand -hex 32`.
- `SEED_ON_EMPTY=false` for a public deployment.

Attach a persistent volume at `/data` before accepting users. The app intentionally fails to start in production if no PostgreSQL connection is configured. When using the bundled database, the entrypoint provides that connection internally. When using an external database, provide `DATABASE_URL` yourself.

Compose quick start:

```bash
cp .env.example .env
# Set JWT_SECRET and POSTGRES_PASSWORD
docker compose up -d --build
curl http://localhost:3000/api/health
```

Expected health response includes `"engine":"postgres"`.

## Backups and recovery

Volume persistence protects data across container redeploys but is not a backup. For the Compose deployment, schedule `scripts/backup.sh` and keep the resulting SQL dump off-host. Restore into a stopped/fresh PostgreSQL cluster with `gunzip -c backup.sql.gz | docker compose exec -T app psql -U krave krave` (adapt the target DB appropriately; rehearse recovery before launch).

For Railway/Fly, use platform-supported volume snapshots and/or run `pg_dump` inside the app container and transfer the dump off-platform. Do not rely only on the same volume that stores the live database.

## Important migration note

Changing from an existing SQLite database or external PostgreSQL instance to the bundled cluster does **not** automatically copy records. Export/import data separately before switching `DATABASE_URL` if existing accounts, messages, or reports need to be retained. The demo runner seeds sample data only into an empty local development database; do not run it against production.
