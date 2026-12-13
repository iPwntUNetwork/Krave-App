#!/usr/bin/env bash
# KRAVE nightly backup — external Postgres or bundled Postgres (Docker Compose) / SQLite file.
# Usage: BACKUP_DIR=/backups ./scripts/backup.sh
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"
STAMP="$(date +%F-%H%M)"
if [ -n "${DATABASE_URL:-}" ]; then
  echo "Backing up Postgres -> $BACKUP_DIR/krave-$STAMP.sql.gz"
  if command -v pg_dump >/dev/null 2>&1; then
    pg_dump "$DATABASE_URL" | gzip > "$BACKUP_DIR/krave-$STAMP.sql.gz"
  else
    docker compose exec -T app pg_dump "$DATABASE_URL" | gzip > "$BACKUP_DIR/krave-$STAMP.sql.gz"
  fi
elif docker compose ps --status running app >/dev/null 2>&1; then
  echo "Backing up bundled PostgreSQL -> $BACKUP_DIR/krave-$STAMP.sql.gz"
  docker compose exec -T app pg_dump -U krave krave | gzip > "$BACKUP_DIR/krave-$STAMP.sql.gz"
elif [ -f "${DATA_DIR:-server}/krave.db" ]; then
  echo "Backing up SQLite -> $BACKUP_DIR/krave-$STAMP.db.gz"
  gzip -c "${DATA_DIR:-server}/krave.db" > "$BACKUP_DIR/krave-$STAMP.db.gz"
else
  echo "No DATABASE_URL and no SQLite file found — nothing to back up." >&2
  exit 1
fi
# Keep last 14 days
find "$BACKUP_DIR" -type f -mtime +14 -delete
echo "Backup complete."
