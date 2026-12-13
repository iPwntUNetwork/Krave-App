# KRAVE — production image
# Multi-stage: build the React client, then run the API + static build in a slim image.

# ---------- stage 1: build client ----------
FROM node:20-alpine AS client-build
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# ---------- stage 2: server ----------
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production

# better-sqlite3 needs build tools when no prebuilt binary matches; keep alpine slim
RUN apk add --no-cache python3 make g++

COPY server/package*.json ./server/
RUN cd server && npm ci --omit=dev

COPY server/ ./server/
COPY --from=client-build /app/client/dist ./client/dist

# persistent data (SQLite mode) + uploaded photos
ENV DATA_DIR=/data
ENV UPLOADS_DIR=/data/uploads
RUN mkdir -p /data/uploads
VOLUME ["/data"]

EXPOSE 3000
WORKDIR /app/server
CMD ["node", "index.js"]
