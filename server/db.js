// KRAVE data layer — one async interface, two engines.
//
//   DATABASE_URL set   -> PostgreSQL (external or bundled Docker server)
//   DATABASE_URL unset -> SQLite     (local development only)
//
// The app always calls `await db.get(sql, params)` / `db.all` / `db.run`,
// so switching engines is a one-env-var change.

const path = require('path');
const fs = require('fs');

const usePostgres = Boolean(process.env.DATABASE_URL);

// Never silently launch a public deployment against an ephemeral/local SQLite
// file. Production must be explicitly connected to PostgreSQL via DATABASE_URL.
if (process.env.NODE_ENV === 'production' && !usePostgres) {
  throw new Error('DATABASE_URL is required in production. Attach a PostgreSQL database before starting KRAVE.');
}

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------
function createSqlite() {
  const Database = require('better-sqlite3');
  const dataDir = process.env.DATA_DIR || __dirname;
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'krave.db');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  google_sub TEXT,
  name TEXT NOT NULL,
  age INTEGER,
  gender TEXT DEFAULT '',
  bio TEXT DEFAULT '',
  interests TEXT DEFAULT '[]',
  lat REAL,
  lng REAL,
  city TEXT DEFAULT '',
  avatar_url TEXT DEFAULT '',
  show_me TEXT DEFAULT 'everyone',
  is_hidden_from_discover INTEGER NOT NULL DEFAULT 0,
  legal_accepted_at TEXT,
  email_verified_at TEXT,
  age_confirmed_at TEXT,
  terms_accepted_at TEXT,
  privacy_accepted_at TEXT,
  terms_version TEXT DEFAULT '',
  privacy_version TEXT DEFAULT '',
  last_active TEXT,
  session_version INTEGER DEFAULT 1,
  ban_until TEXT,
  ban_reason TEXT,
  ban_set_by INTEGER,
  is_ai INTEGER NOT NULL DEFAULT 0,
  allow_ai_profiles INTEGER NOT NULL DEFAULT 0,
  ai_operator_notes TEXT DEFAULT '',
  ai_reply_instructions TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  position INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_photos_user ON photos(user_id, position);
CREATE TABLE IF NOT EXISTS private_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot IN (0, 1)),
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(user_id, slot)
);
CREATE INDEX IF NOT EXISTS idx_private_photos_user ON private_photos(user_id, created_at);
CREATE TABLE IF NOT EXISTS ai_agent_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL CHECK(category IN ('normal', 'explicit')),
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_agent_images_user_category ON ai_agent_images(user_id, category, id);
CREATE TABLE IF NOT EXISTS likes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK(type IN ('like','pass')),
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(from_user, to_user)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  read INTEGER DEFAULT 0,
  is_unmatched INTEGER NOT NULL DEFAULT 0,
  image_key TEXT
);
CREATE TABLE IF NOT EXISTS chat_rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_rooms_created ON chat_rooms(created_at, id);
CREATE TABLE IF NOT EXISTS chat_room_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_room_messages_room_id ON chat_room_messages(room_id, id);
CREATE TABLE IF NOT EXISTS message_hides (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_message_hides_message ON message_hides(message_id, user_id);
CREATE TABLE IF NOT EXISTS conversation_clears (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cleared_through_id BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id, other_user_id),
  CHECK(user_id <> other_user_id)
);
CREATE TABLE IF NOT EXISTS blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(blocker_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  details TEXT DEFAULT '',
  resolved INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS live_sessions (
  id TEXT PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_name TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live', 'ended')),
  consent_accepted_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_live_sessions_status_started ON live_sessions(status, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_live_sessions_one_live_per_host ON live_sessions(host_id) WHERE status = 'live';
CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_resets_user ON password_resets(user_id);
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_verification_user ON email_verification_tokens(user_id);
CREATE TABLE IF NOT EXISTS support_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT DEFAULT '',
  email TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT DEFAULT 'open',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_status ON support_requests(status, created_at);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  in_app INTEGER NOT NULL DEFAULT 1,
  push INTEGER NOT NULL DEFAULT 0,
  email INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS notification_email_log (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  last_sent_at TEXT NOT NULL,
  PRIMARY KEY(user_id, event_type)
);
CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT DEFAULT '[]',
  label TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
CREATE TABLE IF NOT EXISTS webauthn_challenges (
  flow_id TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  ceremony TEXT NOT NULL,
  challenge TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
`);

  db.exec(`CREATE TABLE IF NOT EXISTS ai_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL
  )`);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('email_verified_at')) db.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
  if (!cols.includes('show_me')) db.exec("ALTER TABLE users ADD COLUMN show_me TEXT DEFAULT 'everyone'");
  if (!cols.includes('is_hidden_from_discover')) db.exec('ALTER TABLE users ADD COLUMN is_hidden_from_discover INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('legal_accepted_at')) db.exec('ALTER TABLE users ADD COLUMN legal_accepted_at TEXT');
  if (!cols.includes('last_active')) db.exec('ALTER TABLE users ADD COLUMN last_active TEXT');
  if (!cols.includes('is_admin')) db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER DEFAULT 0');
  if (!cols.includes('is_ai')) db.exec('ALTER TABLE users ADD COLUMN is_ai INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('allow_ai_profiles')) db.exec('ALTER TABLE users ADD COLUMN allow_ai_profiles INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('ai_operator_notes')) db.exec("ALTER TABLE users ADD COLUMN ai_operator_notes TEXT DEFAULT ''");
  if (!cols.includes('ai_reply_instructions')) db.exec("ALTER TABLE users ADD COLUMN ai_reply_instructions TEXT DEFAULT ''");
  if (!cols.includes('is_banned')) db.exec('ALTER TABLE users ADD COLUMN is_banned INTEGER DEFAULT 0');
  if (!cols.includes('google_sub')) db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
  if (!cols.includes('session_version')) db.exec('ALTER TABLE users ADD COLUMN session_version INTEGER DEFAULT 1');
  if (!cols.includes('age_confirmed_at')) db.exec('ALTER TABLE users ADD COLUMN age_confirmed_at TEXT');
  if (!cols.includes('terms_accepted_at')) db.exec('ALTER TABLE users ADD COLUMN terms_accepted_at TEXT');
  if (!cols.includes('privacy_accepted_at')) db.exec('ALTER TABLE users ADD COLUMN privacy_accepted_at TEXT');
  if (!cols.includes('terms_version')) db.exec("ALTER TABLE users ADD COLUMN terms_version TEXT DEFAULT ''");
  if (!cols.includes('privacy_version')) db.exec("ALTER TABLE users ADD COLUMN privacy_version TEXT DEFAULT ''");
  if (!cols.includes('ban_until')) db.exec('ALTER TABLE users ADD COLUMN ban_until TEXT');
  if (!cols.includes('ban_reason')) db.exec('ALTER TABLE users ADD COLUMN ban_reason TEXT');
  if (!cols.includes('ban_set_by')) db.exec('ALTER TABLE users ADD COLUMN ban_set_by INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL');
  const messageCols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!messageCols.includes('is_unmatched')) db.exec('ALTER TABLE messages ADD COLUMN is_unmatched INTEGER NOT NULL DEFAULT 0');
  if (!messageCols.includes('image_key')) db.exec('ALTER TABLE messages ADD COLUMN image_key TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_unmatched_sender_created ON messages(sender_id, created_at) WHERE is_unmatched = 1');
  const rcols = db.prepare('PRAGMA table_info(reports)').all().map((c) => c.name);
  if (!rcols.includes('resolved')) db.exec('ALTER TABLE reports ADD COLUMN resolved INTEGER DEFAULT 0');

  // Keep SQLite's native INSERT OR REPLACE / INSERT OR IGNORE semantics.
  // The Postgres adapter translates those statements to ON CONFLICT clauses.
  function translate(sql) {
    return sql;
  }

  return {
    engine: 'sqlite',
    file,
    // async facade over the synchronous driver
    async get(sql, params = []) { return db.prepare(translate(sql)).get(...params); },
    async all(sql, params = []) { return db.prepare(translate(sql)).all(...params); },
    async run(sql, params = []) {
      const stmt = db.prepare(translate(sql));
      const r = stmt.run(...params);
      return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
    },
    async exec(sql) { db.exec(sql); },
    async close() { db.close(); },
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------
function createPostgres() {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    options: '-c timezone=Australia/Melbourne',
    max: parseInt(process.env.DATABASE_POOL_MAX || '10', 10),
  });

  // The whole app is written in SQLite-flavoured SQL: `?` placeholders and
  // datetime('now'). Translate to Postgres $1..$n / now() here so there is
  // exactly one copy of each query in the codebase.
  function translate(sql) {
    let i = 0;
    let out = sql.replace(/\?/g, () => `$${++i}`);
    // SQLite UPSERT idioms -> Postgres
    out = out.replace(/INSERT OR REPLACE INTO likes \(from_user, to_user, type\) VALUES \(\$\d+, \$\d+, \$\d+\)/i,
      'INSERT INTO likes (from_user, to_user, type) VALUES ($1, $2, $3) ON CONFLICT (from_user, to_user) DO UPDATE SET type = EXCLUDED.type');
    out = out.replace(/INSERT OR IGNORE INTO blocks \(blocker_id, blocked_id\) VALUES \(\$\d+, \$\d+\)/i,
      'INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT (blocker_id, blocked_id) DO NOTHING');
    out = out.replace(/datetime\('now',\s*'-([0-9.]+) minutes'\)/gi, "now() - interval '$1 minutes'");
    out = out.replace(/datetime\('now',\s*'-24 hours'\)/gi, "now() - interval '24 hours'");
    out = out.replace(/datetime\('now'\)/gi, 'now()');
    return out;
  }

  async function q(sql, params = []) {
    return pool.query(translate(sql), params);
  }

  return {
    engine: 'postgres',
    async get(sql, params = []) { const r = await q(sql, params); return r.rows[0]; },
    async all(sql, params = []) { const r = await q(sql, params); return r.rows; },
    async run(sql, params = []) {
      // RETURNING * works for both id-backed tables and composite/alternate
      // primary-key tables; only expose an id when the inserted row has one.
      const isInsert = /^\s*INSERT/i.test(sql) && !/RETURNING/i.test(sql);
      const r = await q(isInsert ? sql + ' RETURNING *' : sql, params);
      return { changes: r.rowCount, lastInsertRowid: r.rows[0] ? r.rows[0].id : undefined };
    },
    async exec(sql) { await pool.query(sql); },
    async close() { await pool.end(); },

    async migrate() {
      await pool.query(`
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  google_sub TEXT,
  name TEXT NOT NULL,
  age INTEGER,
  gender TEXT DEFAULT '',
  bio TEXT DEFAULT '',
  interests TEXT DEFAULT '[]',
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  city TEXT DEFAULT '',
  avatar_url TEXT DEFAULT '',
  show_me TEXT DEFAULT 'everyone',
  is_hidden_from_discover INTEGER NOT NULL DEFAULT 0,
  legal_accepted_at TIMESTAMPTZ,
  email_verified_at TIMESTAMPTZ,
  age_confirmed_at TIMESTAMPTZ,
  terms_accepted_at TIMESTAMPTZ,
  privacy_accepted_at TIMESTAMPTZ,
  terms_version TEXT DEFAULT '',
  privacy_version TEXT DEFAULT '',
  last_active TIMESTAMPTZ,
  session_version INTEGER DEFAULT 1,
  ban_until TIMESTAMPTZ,
  ban_reason TEXT,
  ban_set_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  is_ai INTEGER NOT NULL DEFAULT 0,
  allow_ai_profiles INTEGER NOT NULL DEFAULT 0,
  ai_operator_notes TEXT DEFAULT '',
  ai_reply_instructions TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS photos (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  position INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_photos_user ON photos(user_id, position);
CREATE TABLE IF NOT EXISTS private_photos (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot IN (0, 1)),
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(user_id, slot)
);
CREATE INDEX IF NOT EXISTS idx_private_photos_user ON private_photos(user_id, created_at);
CREATE TABLE IF NOT EXISTS ai_agent_images (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL CHECK(category IN ('normal', 'explicit')),
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_agent_images_user_category ON ai_agent_images(user_id, category, id);
CREATE TABLE IF NOT EXISTS likes (
  id SERIAL PRIMARY KEY,
  from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK(type IN ('like','pass')),
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(from_user, to_user)
);
CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  read INTEGER DEFAULT 0,
  is_unmatched INTEGER NOT NULL DEFAULT 0,
  image_key TEXT
);
CREATE TABLE IF NOT EXISTS chat_rooms (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_rooms_name_lower ON chat_rooms(LOWER(name));
CREATE INDEX IF NOT EXISTS idx_chat_rooms_created ON chat_rooms(created_at, id);
CREATE TABLE IF NOT EXISTS chat_room_messages (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_room_messages_room_id ON chat_room_messages(room_id, id);
CREATE TABLE IF NOT EXISTS message_hides (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_message_hides_message ON message_hides(message_id, user_id);
CREATE TABLE IF NOT EXISTS conversation_clears (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cleared_through_id BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id, other_user_id),
  CHECK(user_id <> other_user_id)
);
CREATE TABLE IF NOT EXISTS blocks (
  id SERIAL PRIMARY KEY,
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(blocker_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id SERIAL PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  details TEXT DEFAULT '',
  resolved INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS live_sessions (
  id TEXT PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_name TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live', 'ended')),
  consent_accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_live_sessions_status_started ON live_sessions(status, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_live_sessions_one_live_per_host ON live_sessions(host_id) WHERE status = 'live';
CREATE TABLE IF NOT EXISTS password_resets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_resets_user ON password_resets(user_id);
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_verification_user ON email_verification_tokens(user_id);
CREATE TABLE IF NOT EXISTS support_requests (
  id SERIAL PRIMARY KEY,
  name TEXT DEFAULT '',
  email TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT DEFAULT 'open',
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_support_status ON support_requests(status, created_at);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  in_app INTEGER NOT NULL DEFAULT 1,
  push INTEGER NOT NULL DEFAULT 0,
  email INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notification_email_log (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  last_sent_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(user_id, event_type)
);
CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT DEFAULT '[]',
  label TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
CREATE TABLE IF NOT EXISTS webauthn_challenges (
  flow_id TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  ceremony TEXT NOT NULL,
  challenge TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_hidden_from_discover INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_unmatched INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS image_key TEXT;
CREATE INDEX IF NOT EXISTS idx_messages_unmatched_sender_created ON messages(sender_id, created_at) WHERE is_unmatched = 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS legal_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS age_confirmed_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_version TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_set_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_ai INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS allow_ai_profiles INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_operator_notes TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_reply_instructions TEXT DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS resolved INTEGER DEFAULT 0;
CREATE TABLE IF NOT EXISTS ai_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL
);
`);
    },
  };
}

const db = usePostgres ? createPostgres() : createSqlite();

module.exports = db;
