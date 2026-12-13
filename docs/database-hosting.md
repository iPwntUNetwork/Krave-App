# Hosting the KRAVE Database — Decision Guide

## TL;DR

**Start on one server with SQLite (what you have now), then move the database to managed Postgres the moment you invite strangers in.**

- **Phase 0 (now / testing with friends):** Host app + SQLite on one small server with a persistent disk. Cheapest, fastest, and SQLite is genuinely fine at this scale.
- **Phase 1 (real users):** Same server or a PaaS, but database moves to **managed Postgres** (Neon or Railway). Reason: backups, point-in-time recovery, no corruption risk on redeploys, and you can scale the app and DB independently.
- **Phase 2 (scale):** Postgres + object storage (S3/Cloudinary) for photos + Redis for Socket.io presence. That's when you're past thousands of daily users.

The mistake to avoid is hosting the database **as a local file on an ephemeral host** (like a serverless platform or a container with no volume). One redeploy and every user account is gone.

---

## Option comparison

| | **SQLite on the app server** | **Managed Postgres (Neon/Railway)** | **Self-hosted Postgres on the same VPS** | **Managed Postgres, separate server** |
|---|---|---|---|---|
| Cost | $0 extra (server only) | $0–19/mo | $0 extra (VPS only) | $15–50/mo |
| Setup effort | none (done) | ~30 min (connection string + migrations) | ~1–2 hours (install, tune, backups) | ~45 min |
| Backups | ❌ you must script them | ✅ automatic + PITR | ⚠️ you must script them | ✅ automatic |
| Data-loss risk on redeploy | ⚠️ high unless persistent volume | ✅ none | ✅ (if volume mounted) | ✅ none |
| Concurrent users | ~50–200 reasonably | thousands+ | thousands+ | thousands+ |
| Scaling | single machine only | scale independently | manual | independent |
| Ops burden | none | none | high (patching, tuning, monitoring) | low |
| Connection latency | ~0 (same process) | 5–40 ms | ~0 | 5–40 ms |
| Good for | MVP, friends, beta | launch, growth | hobbyist infra lovers | serious production |

---

## Why "same server for app + database" is usually right to start

1. **Zero network latency** — queries are a local file read, not a network hop.
2. **One thing to deploy, one thing to back up.** Fewer moving parts while you're still building.
3. **Cheap** — a $5–7/mo VPS (Hetzner, DigitalOcean, Fly.io) runs both comfortably for hundreds of users.
4. **The failure mode is honest**: you know exactly where your data is.

But **on the same server only works safely if the disk is persistent**:

- ✅ VPS with a real disk (Hetzner, DigitalOcean Droplet, Fly.io volume, Railway volume)
- ❌ Vercel/Netlify serverless functions (ephemeral filesystem — DB vanishes)
- ❌ Render free web services without a mounted disk
- ❌ Any container platform where the container is rebuilt fresh each deploy without a volume

---

## Why you should graduate to managed Postgres before real growth

1. **Backups are the difference between "an outage" and "the company is over."** Managed Postgres gives you daily snapshots + point-in-time recovery by default. Self-managed SQLite gives you nothing unless you build it.
2. **Redeploys can't kill it.** The database is a separate service with its own lifecycle.
3. **Concurrent writes.** SQLite serialises writes; one long transaction blocks everyone. Postgres handles concurrent writers properly — matters as soon as you have real chat traffic.
4. **Socket.io + multiple app instances.** When you eventually run 2+ app servers, they all need to share one database. A local SQLite file can't do that; networked Postgres can.
5. **It's a small change for me to make.** I kept the SQL standard, so the port is: swap `better-sqlite3` for `pg`, rewrite the ~15 queries to use `$1` placeholders instead of `?`, and run a one-time export/import. Half a day, tested.

---

## Concrete recommendation for KRAVE

**Right now (this week):**

```
┌─────────────────────────────────────┐
│  Hetzner CX22 or DO droplet ($5-7)  │
│                                     │
│  nginx → Node app (Express + SIO)   │
│  /var/krave/krave.db  (SQLite)      │
│  /var/krave/uploads/  (photos)      │
│                                     │
│  nightly: sqlite3 .backup → S3/B2   │
└─────────────────────────────────────┘
```

That's a working public app for a few hundred users, with a nightly backup script I can write for you. Total ~$6/mo.

**When you invite strangers or hit ~100 concurrent users:**

```
┌──────────────────┐        ┌──────────────────────┐
│  Fly.io / Railway │  TLS   │  Neon Postgres        │
│  Node app + SIO   │───────▶│  (managed, backed up) │
│  photos → S3      │        │  $0-19/mo             │
└──────────────────┘        └──────────────────────┘
```

**Why not "self-hosted Postgres on the same VPS" as the middle step?** It's a valid choice, but it means you own patching, tuning, backups and monitoring. At this stage that's unpaid sysadmin work for zero user-visible benefit over a $0–5/mo managed Neon instance. Only pick it if you specifically want everything on one box for privacy or latency reasons.

**Why not Neon/Railway Postgres *now*, on day one?** You could — the migration is the same work later, and Neon's free tier is genuinely free. The only reason to wait is that SQLite is already working here and you're still changing the schema. My advice: do the Postgres migration **once the feature set stabilises**, not in the middle of feature work.

---

## Migration path I can execute for you

1. Add `DATABASE_URL` env var; abstract the DB layer behind a small interface (queries already isolated in `db.js` + route handlers).
2. Convert `?` placeholders → `$1...` and `datetime('now')` → `now()`; wrap in async.
3. One-time migration script: export SQLite → `INSERT` statements → Postgres.
4. Photos: switch `/uploads` writes to S3 (or keep local on a VPS volume — fine at first).
5. Smoke-test everything (I have Playwright tests for the whole app already).

Say the word and I'll start with the DB abstraction layer, which is the safest first step and keeps SQLite working while I go.

---

## Hosting picks, ranked for KRAVE

| Rank | Host | Why | Cost |
|---|---|---|---|
| 1 | **Fly.io** | Volumes for SQLite, cheap, global, great Node support, easy Postgres attach | $0–10/mo |
| 2 | **Railway** | Easiest DX, persistent volumes, one-click Postgres, GitHub deploys | $5/mo |
| 3 | **Hetzner VPS** | Cheapest raw power, you control everything | €4/mo |
| 4 | **Render** | Good free tier, but needs paid disk for persistence | $7/mo |
| 5 | **DigitalOcean** | Reliable, bigger ecosystem, slightly pricier | $6/mo |

**Avoid for the database:** Vercel/Netlify serverless (no persistent disk), free Render web services without a disk, any platform where "redeploy = fresh filesystem".
