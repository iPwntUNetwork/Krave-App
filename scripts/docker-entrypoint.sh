#!/usr/bin/env bash
# Run PostgreSQL and KRAVE in one container for the bundled-database deployment.
# Set DATABASE_URL to use an external Postgres instead.
set -Eeuo pipefail

UPLOADS_DIR="${UPLOADS_DIR:-/data/uploads}"
mkdir -p "$UPLOADS_DIR"
chown -R node:node "$UPLOADS_DIR"

if [[ -n "${DATABASE_URL:-}" ]]; then
  echo "[krave] Using external PostgreSQL from DATABASE_URL"
  exec runuser -u node --preserve-environment -- node /app/server/index.js
fi

: "${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD (use: openssl rand -hex 32)}"

PG_BIN="$(find /usr/lib/postgresql -type f -name pg_ctl | sed 's|/pg_ctl$||' | sort -V | tail -n1)"
if [[ -z "$PG_BIN" ]]; then
  echo '[krave] PostgreSQL server binaries not found in image' >&2
  exit 1
fi
PGDATA="${PGDATA:-/data/postgres}"
PGPORT="${POSTGRES_PORT:-5432}"
mkdir -p "$PGDATA"
chown -R postgres:postgres "$PGDATA"

if [[ ! -s "$PGDATA/PG_VERSION" ]]; then
  password_file="$(mktemp)"
  printf '%s\n' "$POSTGRES_PASSWORD" > "$password_file"
  chmod 600 "$password_file"
  chown postgres:postgres "$password_file"
  echo "[krave] Initializing bundled PostgreSQL cluster at $PGDATA"
  runuser -u postgres -- "$PG_BIN/initdb" \
    --pgdata="$PGDATA" \
    --username=krave \
    --pwfile="$password_file" \
    --auth-host=scram-sha-256 \
    --auth-local=trust \
    --encoding=UTF8
  rm -f "$password_file"
fi

export PGDATA PGPORT
runuser -u postgres -- "$PG_BIN/pg_ctl" \
  --pgdata="$PGDATA" \
  --log="$PGDATA/server.log" \
  --options="-h 127.0.0.1 -p $PGPORT -c timezone=Australia/Melbourne" \
  --wait start

# initdb only creates the template databases; create the app database.
if ! runuser -u postgres -- "$PG_BIN/psql" -p "$PGPORT" -U krave -d postgres -tAc \
      "SELECT 1 FROM pg_database WHERE datname = 'krave'" | grep -q 1; then
  echo "[krave] Creating database 'krave'"
  runuser -u postgres -- "$PG_BIN/createdb" -p "$PGPORT" -U krave -O krave krave
fi

encoded_password="$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$POSTGRES_PASSWORD")"
export DATABASE_URL="postgresql://krave:${encoded_password}@127.0.0.1:${PGPORT}/krave"
export DATABASE_SSL=false

echo "[krave] Bundled PostgreSQL is ready; starting KRAVE API"
runuser -u node --preserve-environment -- node /app/server/index.js &
APP_PID=$!

SHUTDOWN_DONE=0
shutdown() {
  if [[ "$SHUTDOWN_DONE" == "1" ]]; then return; fi
  SHUTDOWN_DONE=1
  echo "[krave] Shutting down app and bundled PostgreSQL"
  kill -TERM "$APP_PID" 2>/dev/null || true
  wait "$APP_PID" 2>/dev/null || true
  runuser -u postgres -- "$PG_BIN/pg_ctl" --pgdata="$PGDATA" --mode=fast --wait stop || true
}
trap shutdown EXIT TERM INT

set +e
wait "$APP_PID"
app_status=$?
set -e
exit "$app_status"
