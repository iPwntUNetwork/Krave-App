const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const db = require('./db');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });

const IS_PROD = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;

// JWT secret: required in production, random per-boot fallback in dev
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  if (IS_PROD) {
    console.error('FATAL: JWT_SECRET must be set in production');
    process.exit(1);
  }
  // persist across restarts so dev sessions survive a server bounce
  const secretFile = path.join(process.env.DATA_DIR || __dirname, '.jwt-dev-secret');
  try {
    JWT_SECRET = fs.readFileSync(secretFile, 'utf8').trim();
  } catch {
    JWT_SECRET = require('crypto').randomBytes(32).toString('hex');
    try { fs.writeFileSync(secretFile, JWT_SECRET, { mode: 0o600 }); } catch { /* read-only fs */ }
  }
  console.warn('[dev] JWT_SECRET not set — using a local dev secret in .jwt-dev-secret');
}

// Uploaded photos live on a persistent volume in production
const uploadsDir = process.env.UPLOADS_DIR || path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '8mb' }));

// request log (quiet in production except errors)
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    const t0 = Date.now();
    res.on('finish', () => {
      if (!IS_PROD || res.statusCode >= 400) {
        console.log(`${new Date().toISOString()} ${req.method} ${req.path} -> ${res.statusCode} (${Date.now() - t0}ms)`);
      }
    });
  }
  next();
});

// ---------- tiny in-memory rate limiter (no extra deps) ----------
const buckets = new Map();
function rateLimit({ windowMs = 60_000, max = 60, key = (req) => req.ip, message = 'Too many requests, slow down.' } = {}) {
  return (req, res, next) => {
    const k = key(req);
    const now = Date.now();
    const b = buckets.get(k) || { count: 0, reset: now + windowMs };
    if (now > b.reset) { b.count = 0; b.reset = now + windowMs; }
    b.count += 1;
    buckets.set(k, b);
    if (b.count > max) return res.status(429).json({ error: message });
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
}, 60_000).unref();

const authLimiter = rateLimit({ windowMs: 15 * 60_000, max: 30, message: 'Too many attempts — try again in a few minutes.' });
const writeLimiter = rateLimit({ windowMs: 60_000, max: 120 });

// ---------- static assets ----------
app.use('/avatars', express.static(path.join(__dirname, 'public', 'avatars'), { maxAge: '7d' }));
app.use('/uploads', express.static(uploadsDir, { maxAge: '30d', immutable: true }));

// ---------- helpers ----------
function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}

function extractToken(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  if (req.query.token) return String(req.query.token);
  const xt = req.headers['x-auth-token'];
  if (xt) return String(xt);
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)krave_token=([^;]+)/);
  if (m) return decodeURIComponent(m[1]);
  return null;
}

async function auth(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    db.run("UPDATE users SET last_active = datetime('now') WHERE id = ?", [req.user.id]).catch(() => {});
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid session' });
  }
}

// Wrap async route handlers so rejections hit the error middleware
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// timestamps come back as Date (Postgres) or string (SQLite) — normalise to ISO string
function isoTime(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v).replace(' ', 'T') + 'Z';
}

async function publicUser(u) {
  if (!u) return null;
  let interests = [];
  try { interests = JSON.parse(u.interests || '[]'); } catch { interests = []; }
  const photos = (await db.all('SELECT url FROM photos WHERE user_id = ? ORDER BY position, id', [u.id])).map((r) => r.url);
  const gallery = u.avatar_url && !photos.includes(u.avatar_url)
    ? [u.avatar_url, ...photos]
    : (photos.length ? photos : (u.avatar_url ? [u.avatar_url] : []));
  const lastActiveMs = u.last_active ? new Date(isoTime(u.last_active)).getTime() : 0;
  return {
    id: u.id,
    name: u.name,
    age: u.age,
    gender: u.gender,
    bio: u.bio,
    interests,
    lat: u.lat,
    lng: u.lng,
    city: u.city,
    avatar_url: u.avatar_url || gallery[0] || '',
    photos: gallery,
    show_me: u.show_me || 'everyone',
    last_active: isoTime(u.last_active),
    online: lastActiveMs > 0 && Date.now() - lastActiveMs < 2 * 60 * 1000,
  };
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function blockedIds(userId) {
  const rows = await db.all(
    'SELECT blocked_id AS id FROM blocks WHERE blocker_id = ? UNION SELECT blocker_id AS id FROM blocks WHERE blocked_id = ?',
    [userId, userId]
  );
  return new Set(rows.map((r) => r.id));
}

// ---------- auth routes ----------
app.post('/api/auth/register', authLimiter, ah(async (req, res) => {
  const { email, password, name, age, gender, bio, interests, lat, lng, city, avatar_url } = req.body || {};
  if (!email || !password || !name) return res.status(400).json({ error: 'Email, password and name are required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address looks invalid' });

  const existing = await db.get('SELECT id FROM users WHERE email = ?', [email.toLowerCase()]);
  if (existing) return res.status(409).json({ error: 'An account with that email already exists' });

  const info = await db.run(
    `INSERT INTO users (email, password_hash, name, age, gender, bio, interests, lat, lng, city, avatar_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      email.toLowerCase(),
      bcrypt.hashSync(password, 10),
      String(name).slice(0, 60),
      age ? parseInt(age) : null,
      gender || '',
      bio || '',
      JSON.stringify(Array.isArray(interests) ? interests : []),
      lat != null ? parseFloat(lat) : null,
      lng != null ? parseFloat(lng) : null,
      city || '',
      avatar_url || '',
    ]
  );
  const user = await db.get('SELECT * FROM users WHERE id = ?', [info.lastInsertRowid]);
  res.json({ token: signToken(user), user: await publicUser(user) });
}));

app.post('/api/auth/login', authLimiter, ah(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
  const user = await db.get('SELECT * FROM users WHERE email = ?', [email.toLowerCase()]);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  res.json({ token: signToken(user), user: await publicUser(user) });
}));

app.get('/api/health', ah(async (req, res) => {
  let dbOk = true;
  try { await db.get('SELECT 1 AS ok'); } catch { dbOk = false; }
  res.status(dbOk ? 200 : 503).json({ ok: dbOk, app: 'KRAVE', engine: db.engine, time: new Date().toISOString() });
}));

// ---------- profile ----------
app.get('/api/me', auth, ah(async (req, res) => {
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });
  const incoming = await db.get(
    `SELECT COUNT(*) AS c FROM likes l
     WHERE l.to_user = ? AND l.type = 'like'
     AND NOT EXISTS (SELECT 1 FROM likes WHERE from_user = ? AND to_user = l.from_user)`,
    [me.id, me.id]
  );
  res.json({ ...(await publicUser(me)), email: me.email, incoming_likes: Number(incoming.c) });
}));

app.put('/api/me', auth, writeLimiter, ah(async (req, res) => {
  const { name, age, gender, bio, interests, lat, lng, city, avatar_url, show_me } = req.body || {};
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });

  await db.run(
    `UPDATE users SET name = ?, age = ?, gender = ?, bio = ?, interests = ?, lat = ?, lng = ?, city = ?, avatar_url = ?
     WHERE id = ?`,
    [
      name ?? me.name,
      age != null ? parseInt(age) : me.age,
      gender ?? me.gender,
      bio ?? me.bio,
      JSON.stringify(Array.isArray(interests) ? interests : JSON.parse(me.interests || '[]')),
      lat != null ? parseFloat(lat) : me.lat,
      lng != null ? parseFloat(lng) : me.lng,
      city ?? me.city,
      avatar_url ?? me.avatar_url,
      me.id,
    ]
  );
  if (show_me && ['everyone', 'women', 'men', 'nonbinary'].includes(show_me)) {
    await db.run('UPDATE users SET show_me = ? WHERE id = ?', [show_me, me.id]);
  }
  const updated = await db.get('SELECT * FROM users WHERE id = ?', [me.id]);
  res.json(await publicUser(updated));
}));

app.get('/api/users/:id', auth, ah(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [parseInt(req.params.id)]);
  if (!u) return res.status(404).json({ error: 'User not found' });
  res.json(await publicUser(u));
}));

// ---------- discovery & swiping ----------
app.get('/api/discover', auth, ah(async (req, res) => {
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });
  const maxDistance = parseFloat(req.query.maxDistance) || 50;
  const minAge = parseInt(req.query.minAge) || 18;
  const maxAge = parseInt(req.query.maxAge) || 99;

  const swipedRows = await db.all('SELECT to_user FROM likes WHERE from_user = ?', [me.id]);
  const swiped = new Set(swipedRows.map((r) => r.to_user));
  const blocked = await blockedIds(me.id);
  const all = await db.all('SELECT * FROM users WHERE id != ?', [me.id]);

  const showMe = me.show_me || 'everyone';
  const genderOk = (u) => {
    if (showMe === 'everyone') return true;
    const g = (u.gender || '').toLowerCase();
    if (showMe === 'women') return g === 'female';
    if (showMe === 'men') return g === 'male';
    if (showMe === 'nonbinary') return g === 'non-binary' || g === 'nonbinary';
    return true;
  };

  const candidates = all.filter(
    (u) => genderOk(u) && !swiped.has(u.id) && !blocked.has(u.id) && (u.age == null || (u.age >= minAge && u.age <= maxAge))
  );

  const result = [];
  for (const u of candidates) {
    result.push({
      ...(await publicUser(u)),
      distance_km:
        me.lat != null && u.lat != null ? Math.round(haversineKm(me.lat, me.lng, u.lat, u.lng) * 10) / 10 : null,
    });
  }
  result.sort((a, b) => (a.distance_km ?? 99999) - (b.distance_km ?? 99999));
  res.json(result.filter((u) => u.distance_km == null || u.distance_km <= maxDistance));
}));

app.post('/api/swipe', auth, writeLimiter, ah(async (req, res) => {
  const { userId, type } = req.body || {};
  if (!['like', 'pass'].includes(type)) return res.status(400).json({ error: 'Invalid swipe type' });
  const target = await db.get('SELECT * FROM users WHERE id = ?', [parseInt(userId)]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'You cannot swipe on yourself' });
  if ((await blockedIds(req.user.id)).has(target.id)) return res.status(403).json({ error: 'You have blocked this user' });

  await db.run('INSERT OR REPLACE INTO likes (from_user, to_user, type) VALUES (?, ?, ?)', [req.user.id, target.id, type]);

  let matched = false;
  if (type === 'like') {
    const back = await db.get(
      "SELECT * FROM likes WHERE from_user = ? AND to_user = ? AND type = 'like'",
      [target.id, req.user.id]
    );
    if (back) matched = true;
  }
  if (matched) {
    const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    io.to(`user:${target.id}`).emit('match:new', await publicUser(me));
  }
  res.json({ matched, match: matched ? await publicUser(target) : null });
}));

// ---------- matches ----------
app.get('/api/matches', auth, ah(async (req, res) => {
  const rows = await db.all(
    `SELECT u.* FROM users u
     WHERE u.id IN (
       SELECT to_user FROM likes WHERE from_user = ? AND type = 'like'
       INTERSECT
       SELECT from_user FROM likes WHERE to_user = ? AND type = 'like'
     )`,
    [req.user.id, req.user.id]
  );

  const blocked = await blockedIds(req.user.id);
  const out = [];
  for (const u of rows) {
    if (blocked.has(u.id)) continue;
    const last = await db.get(
      `SELECT * FROM messages
       WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
       ORDER BY id DESC LIMIT 1`,
      [req.user.id, u.id, u.id, req.user.id]
    );
    const unread = await db.get(
      'SELECT COUNT(*) AS c FROM messages WHERE sender_id = ? AND receiver_id = ? AND read = 0',
      [u.id, req.user.id]
    );
    out.push({
      ...(await publicUser(u)),
      last_message: last
        ? { text: last.text, created_at: isoTime(last.created_at), from_me: last.sender_id === req.user.id }
        : null,
      unread: Number(unread.c),
    });
  }
  out.sort((a, b) => (b.last_message?.created_at || '').localeCompare(a.last_message?.created_at || ''));
  res.json(out);
}));

// ---------- messages ----------
app.get('/api/messages/:userId', auth, ah(async (req, res) => {
  const otherId = parseInt(req.params.userId);
  const other = await db.get('SELECT * FROM users WHERE id = ?', [otherId]);
  if (!other) return res.status(404).json({ error: 'User not found' });
  await db.run('UPDATE messages SET read = 1 WHERE sender_id = ? AND receiver_id = ?', [otherId, req.user.id]);
  const messages = await db.all(
    `SELECT * FROM messages
     WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
     ORDER BY id ASC`,
    [req.user.id, otherId, otherId, req.user.id]
  );
  res.json({
    user: await publicUser(other),
    messages: messages.map((m) => ({ ...m, created_at: isoTime(m.created_at) })),
  });
}));

app.post('/api/messages/:userId', auth, writeLimiter, ah(async (req, res) => {
  const otherId = parseInt(req.params.userId);
  const text = ((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: 'Message cannot be empty' });
  if (text.length > 2000) return res.status(400).json({ error: 'Message too long' });
  const info = await db.run('INSERT INTO messages (sender_id, receiver_id, text) VALUES (?, ?, ?)', [req.user.id, otherId, text]);
  const msg = await db.get('SELECT * FROM messages WHERE id = ?', [info.lastInsertRowid]);
  const payload = { ...msg, created_at: isoTime(msg.created_at) };
  io.to(`user:${otherId}`).emit('message:new', { ...payload, conversationWith: req.user.id });
  res.json(payload);
}));

// ---------- photo gallery ----------
const MAX_PHOTOS = parseInt(process.env.MAX_PHOTOS || '6', 10);

function saveDataUrlPhoto(userId, dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Send a JPEG, PNG or WebP image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 6 * 1024 * 1024) throw new Error('Image too large (max ~6MB)');
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  const isWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (!isJpeg && !isPng && !isWebp) throw new Error('File is not a valid image');
  const ext = isJpeg ? 'jpg' : isPng ? 'png' : 'webp';
  const filename = `u${userId}-${Date.now()}-${Math.floor(Math.random() * 1e4)}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), buf);
  return '/uploads/' + filename;
}

function deletePhotoFile(url) {
  if (!url || !url.startsWith('/uploads/')) return;
  try { fs.unlinkSync(path.join(uploadsDir, path.basename(url))); } catch { /* already gone */ }
}

app.post('/api/me/photos', auth, writeLimiter, ah(async (req, res) => {
  const { dataUrl } = req.body || {};
  const count = Number((await db.get('SELECT COUNT(*) AS c FROM photos WHERE user_id = ?', [req.user.id])).c);
  if (count >= MAX_PHOTOS) return res.status(400).json({ error: `You can have up to ${MAX_PHOTOS} photos` });
  try {
    const url = saveDataUrlPhoto(req.user.id, dataUrl);
    await db.run('INSERT INTO photos (user_id, url, position) VALUES (?, ?, ?)', [req.user.id, url, count]);
    const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!me.avatar_url) await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [url, req.user.id]);
    res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id])));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));

app.delete('/api/me/photos', auth, writeLimiter, ah(async (req, res) => {
  const { url } = req.body || {};
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  const row = await db.get('SELECT * FROM photos WHERE user_id = ? AND url = ?', [req.user.id, url]);
  if (!row && url !== me.avatar_url) return res.status(404).json({ error: 'Photo not found' });
  await db.run('DELETE FROM photos WHERE user_id = ? AND url = ?', [req.user.id, url]);
  deletePhotoFile(url);
  if (me.avatar_url === url) {
    const next = await db.get('SELECT url FROM photos WHERE user_id = ? ORDER BY position, id LIMIT 1', [req.user.id]);
    await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [next ? next.url : '', req.user.id]);
  }
  res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id])));
}));

app.put('/api/me/photos', auth, writeLimiter, ah(async (req, res) => {
  const { order } = req.body || {};
  if (!Array.isArray(order)) return res.status(400).json({ error: 'Send an array of urls' });
  const mineRows = await db.all('SELECT url FROM photos WHERE user_id = ?', [req.user.id]);
  const mine = new Set(mineRows.map((r) => r.url));
  let pos = 0;
  for (const url of order) {
    if (mine.has(url)) await db.run('UPDATE photos SET position = ? WHERE user_id = ? AND url = ?', [pos++, req.user.id, url]);
  }
  const first = order.find((u) => mine.has(u));
  if (first) await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [first, req.user.id]);
  res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id])));
}));

// legacy single-photo replace (kept for older clients)
app.post('/api/me/photo', auth, writeLimiter, ah(async (req, res) => {
  const { dataUrl } = req.body || {};
  try {
    const url = saveDataUrlPhoto(req.user.id, dataUrl);
    const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    await db.run('INSERT INTO photos (user_id, url, position) VALUES (?, ?, 0)', [req.user.id, url]);
    await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [url, req.user.id]);
    if (me.avatar_url && me.avatar_url.startsWith('/uploads/') && me.avatar_url !== url) deletePhotoFile(me.avatar_url);
    await db.run('DELETE FROM photos WHERE user_id = ? AND url != ?', [req.user.id, url]);
    res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id])));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));

// ---------- user search (Skout-style browse) ----------
// GET /api/search?q=&minAge=&maxAge=&distance=&interests=a,b&sort=distance|active|new&online=1
app.get('/api/search', auth, ah(async (req, res) => {
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });

  const q = (req.query.q || '').trim().toLowerCase();
  const minAge = parseInt(req.query.minAge) || 18;
  const maxAge = parseInt(req.query.maxAge) || 99;
  const maxDistance = parseFloat(req.query.distance) || 100;
  const wanted = String(req.query.interests || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const sort = req.query.sort || 'distance';
  const onlineOnly = req.query.online === '1';

  // Search is a browsable directory (Skout-style): show everyone except people
  // you've blocked or who blocked you. Swipe history is surfaced, not filtered,
  // so you can always look someone up again.
  const blocked = await blockedIds(me.id);
  const myActions = new Map(
    (await db.all('SELECT to_user, type FROM likes WHERE from_user = ?', [me.id])).map((r) => [r.to_user, r.type])
  );
  const all = await db.all('SELECT * FROM users WHERE id != ?', [me.id]);

  const results = [];
  for (const u of all) {
    if (blocked.has(u.id)) continue;
    if (u.age != null && (u.age < minAge || u.age > maxAge)) continue;

    let interests = [];
    try { interests = JSON.parse(u.interests || '[]'); } catch { interests = []; }
    const lower = interests.map((i) => String(i).toLowerCase());

    const distance =
      me.lat != null && u.lat != null ? Math.round(haversineKm(me.lat, me.lng, u.lat, u.lng) * 10) / 10 : null;
    if (distance != null && distance > maxDistance) continue;

    // text query matches name, bio, city, or interests
    if (q) {
      const hay = [u.name, u.bio, u.city, ...interests].join(' ').toLowerCase();
      if (!hay.includes(q)) continue;
    }
    // interest filter: any of the requested interests must appear
    if (wanted.length && !wanted.some((w) => lower.includes(w))) continue;

    const prof = await publicUser(u);
    if (onlineOnly && !prof.online) continue;

    results.push({
      ...prof,
      interests,
      distance_km: distance,
      my_action: myActions.get(u.id) || null,
      shared_interests: wanted.length
        ? interests.filter((i) => wanted.includes(String(i).toLowerCase()))
        : [],
    });
  }

  const onlineRank = (u) => (u.online ? 0 : 1);
  const activeRank = (u) => (u.last_active ? -new Date(u.last_active).getTime() : 0);
  if (sort === 'active') results.sort((a, b) => onlineRank(a) - onlineRank(b) || activeRank(a) - activeRank(b));
  else if (sort === 'new') results.sort((a, b) => b.id - a.id);
  else results.sort((a, b) => (a.distance_km ?? 99999) - (b.distance_km ?? 99999));

  res.json(results.slice(0, 100));
}));

// GET /api/interests — popular interests for the filter chips
app.get('/api/interests', auth, ah(async (req, res) => {
  const rows = await db.all('SELECT interests FROM users');
  const counts = new Map();
  for (const r of rows) {
    let list = [];
    try { list = JSON.parse(r.interests || '[]'); } catch { list = []; }
    for (const i of list) {
      const key = String(i);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const top = [...counts.entries()]
    .filter(([, n]) => n >= 1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 24)
    .map(([name, n]) => ({ name, count: n }));
  res.json(top);
}));

// ---------- who liked me ----------
app.get('/api/likes', auth, ah(async (req, res) => {
  const blocked = await blockedIds(req.user.id);
  const rows = await db.all(
    `SELECT u.*, l.created_at AS liked_at, l.type AS like_type
     FROM likes l JOIN users u ON u.id = l.from_user
     WHERE l.to_user = ? AND l.type = 'like'
       AND l.from_user NOT IN (
         SELECT to_user FROM likes WHERE from_user = ? AND type = 'like'
       )
     ORDER BY l.created_at DESC`,
    [req.user.id, req.user.id]
  );
  const out = [];
  for (const u of rows) {
    if (blocked.has(u.id)) continue;
    out.push({ ...(await publicUser(u)), liked_at: isoTime(u.liked_at) });
  }
  res.json(out);
}));

app.post('/api/unlike', auth, writeLimiter, ah(async (req, res) => {
  const { userId } = req.body || {};
  await db.run('DELETE FROM likes WHERE from_user = ? AND to_user = ?', [req.user.id, parseInt(userId)]);
  res.json({ ok: true });
}));

// ---------- safety ----------
app.post('/api/block', auth, writeLimiter, ah(async (req, res) => {
  const target = parseInt((req.body || {}).userId);
  if (!target || target === req.user.id) return res.status(400).json({ error: 'Invalid user' });
  await db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)', [req.user.id, target]);
  await db.run('DELETE FROM likes WHERE (from_user = ? AND to_user = ?) OR (from_user = ? AND to_user = ?)', [
    req.user.id, target, target, req.user.id,
  ]);
  res.json({ ok: true });
}));

app.post('/api/report', auth, writeLimiter, ah(async (req, res) => {
  const { userId, reason, details } = req.body || {};
  const target = parseInt(userId);
  if (!target || !reason) return res.status(400).json({ error: 'A reason is required' });
  await db.run('INSERT INTO reports (reporter_id, reported_id, reason, details) VALUES (?, ?, ?, ?)', [
    req.user.id, target, String(reason).slice(0, 100), String(details || '').slice(0, 1000),
  ]);
  res.json({ ok: true });
}));

// ---------- realtime ----------
io.use((socket, next) => {
  const token = (socket.handshake.auth && socket.handshake.auth.token) || socket.handshake.query.token;
  if (!token) return next(new Error('No token'));
  try {
    socket.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    next(new Error('Invalid token'));
  }
});

const onlineUsers = new Map(); // userId -> connection count

async function matchIdsOf(userId) {
  const rows = await db.all(
    `SELECT to_user AS id FROM likes WHERE from_user = ? AND type = 'like'
     INTERSECT
     SELECT from_user AS id FROM likes WHERE to_user = ? AND type = 'like'`,
    [userId, userId]
  );
  return rows.map((r) => r.id);
}

io.on('connection', async (socket) => {
  socket.join(`user:${socket.user.id}`);
  const uid = socket.user.id;
  onlineUsers.set(uid, (onlineUsers.get(uid) || 0) + 1);
  db.run("UPDATE users SET last_active = datetime('now') WHERE id = ?", [uid]).catch(() => {});
  for (const mid of await matchIdsOf(uid).catch(() => [])) {
    io.to(`user:${mid}`).emit('presence', { userId: uid, online: true });
  }

  socket.on('disconnect', async () => {
    const n = (onlineUsers.get(uid) || 1) - 1;
    if (n <= 0) {
      onlineUsers.delete(uid);
      db.run("UPDATE users SET last_active = datetime('now') WHERE id = ?", [uid]).catch(() => {});
      for (const mid of await matchIdsOf(uid).catch(() => [])) {
        io.to(`user:${mid}`).emit('presence', { userId: uid, online: false });
      }
    } else {
      onlineUsers.set(uid, n);
    }
  });

  socket.on('message:send', async ({ toUserId, text } = {}) => {
    const t = (text || '').trim();
    if (!t || !toUserId || t.length > 2000) return;
    try {
      const info = await db.run('INSERT INTO messages (sender_id, receiver_id, text) VALUES (?, ?, ?)', [socket.user.id, parseInt(toUserId), t]);
      const msg = await db.get('SELECT * FROM messages WHERE id = ?', [info.lastInsertRowid]);
      const payload = { ...msg, created_at: isoTime(msg.created_at) };
      io.to(`user:${toUserId}`).emit('message:new', { ...payload, conversationWith: socket.user.id });
      socket.emit('message:new', { ...payload, conversationWith: parseInt(toUserId) });
    } catch (e) {
      console.error('socket message failed:', e.message);
    }
  });

  socket.on('typing', ({ toUserId, isTyping } = {}) => {
    if (!toUserId) return;
    io.to(`user:${toUserId}`).emit('typing', { fromUserId: socket.user.id, isTyping: !!isTyping });
  });
});

// ---------- serve frontend ----------
const distPath = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(distPath)) {
  const noCache = (res) => res.set('Cache-Control', 'no-store, must-revalidate');
  app.get('/manifest.json', (req, res) => { noCache(res); res.sendFile(path.join(distPath, 'manifest.json')); });
  app.use(express.static(distPath, {
    setHeaders: (res, filePath) => {
      if (/\.html$/.test(filePath)) noCache(res);
    },
  }));
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) { noCache(res); res.sendFile(path.join(distPath, 'index.html')); }
  });
} else {
  app.get('/', (req, res) => res.json({ ok: true, message: 'KRAVE API is running. Build the client to serve the app.' }));
}

// error handler
app.use((err, req, res, next) => {
  console.error('Unhandled route error:', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong on our side' });
});

// ---------- boot ----------
async function start() {
  if (db.engine === 'postgres') {
    await db.migrate();
    console.log('Postgres schema ready');
  }
  // seed demo data on an empty database in production (first boot convenience)
  if (process.env.SEED_ON_EMPTY === 'true') {
    const row = await db.get('SELECT COUNT(*) AS c FROM users');
    if (Number(row.c) === 0) {
      const { seed } = require('./seed');
      await seed();
      console.log('Empty database seeded with demo users');
    }
  }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`KRAVE server listening on http://0.0.0.0:${PORT} (db: ${db.engine})`);
  });
}

if (require.main === module) {
  start().catch((e) => {
    console.error('Failed to start:', e);
    process.exit(1);
  });
}

// graceful shutdown
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    console.log(`${sig} received, shutting down…`);
    server.close();
    await db.close().catch(() => {});
    process.exit(0);
  });
}

module.exports = { app, server, io, start };
