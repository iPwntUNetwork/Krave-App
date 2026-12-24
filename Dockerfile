# KRAVE + bundled PostgreSQL production image.
# PostgreSQL data and uploaded profile photos persist under /data (mount a persistent volume there).

# ---------- stage 1: build client ----------
FROM node:20-bookworm-slim AS client-build
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# ---------- stage 2: app + PostgreSQL ----------
FROM node:20-bookworm-slim
ENV NODE_ENV=production \
    TZ=Australia/Melbourne \
    PORT=3000 \
    DATA_DIR=/data \
    PGDATA=/data/postgres \
    UPLOADS_DIR=/data/uploads

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       postgresql postgresql-client python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app /data/postgres /data/uploads \
    && chown -R node:node /app /data/uploads \
    && chown -R postgres:postgres /data/postgres

WORKDIR /app
COPY server/package*.json ./server/
RUN cd server && npm ci --omit=dev
COPY server/ ./server/
COPY --from=client-build /app/client/dist ./client/dist
COPY scripts/docker-entrypoint.sh /usr/local/bin/krave-entrypoint
RUN chmod +x /usr/local/bin/krave-entrypoint \
    && mkdir -p /data/postgres /data/uploads \
    && chown -R postgres:postgres /data/postgres \
    && chown -R node:node /data/uploads

EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/krave-entrypoint"]
