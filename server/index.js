process.env.TZ = 'Australia/Melbourne';

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const webPush = require('web-push');
const { AccessToken, RoomServiceClient, TrackSource } = require('livekit-server-sdk');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
const db = require('./db');
const storage = require('./storage');
const { DEFAULTS: AI_REPLY_DEFAULTS, generateReply, getConfig: getAiReplyConfig, isValidProviderBaseUrl } = require('./ai-replies');
const { getAiReplyDelayMs, wait: waitForAiReply } = require('./ai-reply-timing');
const { chooseImageForRequest } = require('./ai-image-library');

const app = express();
const server = http.createServer(app);
const corsOrigins = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter((s) => s && s !== '*');
const io = new Server(server, { cors: { origin: corsOrigins.length ? corsOrigins : false } });

const IS_PROD = process.env.NODE_ENV === 'production';
const DEMO_AUTH_ENABLED = !IS_PROD && process.env.DEMO_AUTH_ENABLED === 'true' && process.env.SEED_ON_EMPTY === 'true';
const PORT = process.env.PORT || 3000;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const extraImageOrigins = [];
try { if (process.env.R2_PUBLIC_URL) extraImageOrigins.push(new URL(process.env.R2_PUBLIC_URL).origin); } catch { /* storage validates configuration at startup */ }
// Off by default; set GOOGLE_AUTH_ENABLED=true to bring back the Google button.
const GOOGLE_AUTH_ENABLED = process.env.GOOGLE_AUTH_ENABLED === 'true';
const googleClient = GOOGLE_AUTH_ENABLED && GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;
// Rolling 24-hour swipe allowance.
const SWIPE_LIMIT = Math.max(1, parseInt(process.env.SWIPE_LIMIT || '25', 10) || 25);
const LEGAL_VERSION = '2026-12-13.2';
const BCRYPT_ROUNDS = 12;
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const PUSH_ENABLED = Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);
const AI_SETTING_DEFAULTS = {
  enabled: true,
  providerType: 'openai-compatible',
  baseUrl: '',
  model: '',
  temperature: AI_REPLY_DEFAULTS.temperature,
  maxTokens: AI_REPLY_DEFAULTS.maxTokens,
  maxContextMessages: AI_REPLY_DEFAULTS.maxContextMessages,
  timeoutSeconds: AI_REPLY_DEFAULTS.timeoutSeconds,
  firstDelayMinSeconds: AI_REPLY_DEFAULTS.firstDelayMinSeconds,
  firstDelayMaxSeconds: AI_REPLY_DEFAULTS.firstDelayMaxSeconds,
  activeDelayMinSeconds: AI_REPLY_DEFAULTS.activeDelayMinSeconds,
  activeDelayMaxSeconds: AI_REPLY_DEFAULTS.activeDelayMaxSeconds,
  resumedDelayMinSeconds: AI_REPLY_DEFAULTS.resumedDelayMinSeconds,
  resumedDelayMaxSeconds: AI_REPLY_DEFAULTS.resumedDelayMaxSeconds,
};
let latestAiReplyStatus = { state: 'idle', detail: 'No AI reply attempt recorded yet.', updatedAt: null };
function setAiReplyStatus(state, detail, profileId = null) {
  latestAiReplyStatus = { state, detail, profileId, updatedAt: new Date().toISOString() };
}
async function readAiSettings() {
  const rows = await db.all('SELECT setting_key, setting_value FROM ai_settings');
  const stored = Object.fromEntries(rows.map((row) => [row.setting_key, row.setting_value]));
  const settings = { ...AI_SETTING_DEFAULTS };
  for (const [key, value] of Object.entries(stored)) {
    if (key === 'enabled') settings[key] = value === 'true';
    else if (Object.prototype.hasOwnProperty.call(AI_REPLY_DEFAULTS, key)) settings[key] = Number(value);
    else settings[key] = value;
  }
  settings.apiKey = Object.prototype.hasOwnProperty.call(stored, 'apiKey') ? String(stored.apiKey || '') : '';
  return settings;
}
function publicAiSettings(settings) {
  const { apiKey, ...visible } = settings;
  return {
    ...visible,
    apiKeyConfigured: Boolean(String(apiKey || '').trim()),
    providerReady: Boolean(getAiReplyConfig(settings)),
    runtimeStatus: latestAiReplyStatus,
  };
}
const LIVEKIT_URL = String(process.env.LIVEKIT_URL || '').trim();
const LIVEKIT_API_KEY = String(process.env.LIVEKIT_API_KEY || '').trim();
const LIVEKIT_API_SECRET = String(process.env.LIVEKIT_API_SECRET || '').trim();
let LIVEKIT_HTTP_URL = '';
try {
  const livekitUrl = new URL(LIVEKIT_URL);
  if (livekitUrl.protocol === 'wss:') livekitUrl.protocol = 'https:';
  else if (livekitUrl.protocol === 'ws:' && !IS_PROD) livekitUrl.protocol = 'http:';
  if (['https:', 'http:'].includes(livekitUrl.protocol) && ['', '/'].includes(livekitUrl.pathname) && !livekitUrl.search && !livekitUrl.hash) {
    LIVEKIT_HTTP_URL = livekitUrl.origin;
  }
} catch { /* absent or invalid config disables live */ }
const LIVEKIT_ENABLED = Boolean(LIVEKIT_HTTP_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET && (IS_PROD ? LIVEKIT_HTTP_URL.startsWith('https:') : true));
const livekitRoomService = LIVEKIT_ENABLED ? new RoomServiceClient(LIVEKIT_HTTP_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) : null;
let liveRoomCacheAt = 0;
let liveRoomCache = [];
let liveReconcileInFlight = null;
if (!LIVEKIT_ENABLED) console.info('[live] LiveKit is not configured; live broadcasts are disabled.');
const livekitConnectSources = [];
try {
  const livekitOrigin = new URL(LIVEKIT_URL);
  livekitConnectSources.push(livekitOrigin.origin);
  livekitOrigin.protocol = livekitOrigin.protocol === 'wss:' ? 'https:' : livekitOrigin.protocol === 'ws:' ? 'http:' : livekitOrigin.protocol;
  livekitConnectSources.push(livekitOrigin.origin);
} catch { /* live is optional */ }
if (PUSH_ENABLED) {
  webPush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://kraveapp.date/support', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
} else {
  console.warn('[push] VAPID keys are not configured; browser push notifications are disabled.');
}

// Password recovery is a launch-critical production feature. Fail fast rather
// than silently accepting requests when no delivery provider/sender is set.
if (IS_PROD) {
  const emailFrom = process.env.EMAIL_FROM || '';
  const senderAddress = (emailFrom.match(/<([^<>]+)>/) || [null, emailFrom])[1];
  if (!process.env.RESEND_API_KEY || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(senderAddress) || /@(localhost|yourdomain\.com)\b/i.test(senderAddress)) {
    console.error('FATAL: production password reset requires RESEND_API_KEY and a verified EMAIL_FROM sender.');
    process.exit(1);
  }
}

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
// Helmet sets standard browser security headers. Keep CSP compatible with
// React's inline style attributes and Socket.IO's same-origin websocket.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      fontSrc: ["'self'", 'https:', 'data:'],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:', ...extraImageOrigins],
      mediaSrc: ["'self'", 'blob:'],
      workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'", 'https://accounts.google.com'],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://accounts.google.com'],
      styleSrcAttr: ["'unsafe-inline'"],
      frameSrc: ["'self'", 'https://accounts.google.com'],
      connectSrc: ["'self'", 'ws:', 'wss:', 'https://accounts.google.com', ...livekitConnectSources],
      upgradeInsecureRequests: IS_PROD ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  frameguard: { action: 'sameorigin' },
  hsts: IS_PROD ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
  next();
});
// CORS: same-origin by default; explicitly allow configured origins only.
// The client is served from this origin, so cross-origin access is disabled by
// default. Explicitly allow only configured origins when a separate client is used.
app.use(cors(corsOrigins.length ? { origin: corsOrigins } : { origin: false }));
if (IS_PROD && (!process.env.CORS_ORIGIN || process.env.CORS_ORIGIN.trim() === '*')) {
  console.warn('[security] CORS_ORIGIN is unset or wildcard; cross-origin requests are disabled by default.');
}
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
function rateLimit({ windowMs = 60_000, max = 60, key = (req) => req.ip, message = 'Too many requests, slow down.' } = {}) {
  // Each limiter keeps its own buckets; sharing one map made unrelated routes
  // consume each other's quotas (e.g. photo uploads exhausting support requests).
  const buckets = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
  }, 60_000).unref();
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

const authLimiter = rateLimit({ windowMs: 15 * 60_000, max: 30, message: 'Too many sign-in attempts. Please wait up to 15 minutes before trying again.' });
const verificationLimiter = rateLimit({ windowMs: 60 * 60_000, max: 3, message: 'Too many verification requests. Please wait an hour before trying again.' });
const verificationEmailLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 3,
  key: (req) => String((req.body && req.body.email) || '').trim().toLowerCase() || req.ip,
  message: 'Too many verification requests for this address. Please wait an hour before trying again.',
});
const supportLimiter = rateLimit({ windowMs: 60 * 60_000, max: 5, message: 'Too many support requests. Please try again later.' });
const writeLimiter = rateLimit({ windowMs: 60_000, max: 120 });
const liveStartLimiter = rateLimit({ windowMs: 10 * 60_000, max: 4, key: (req) => String((req.user && req.user.id) || req.ip), message: 'Too many live sessions started recently. Please wait before trying again.' });
const messageLimiter = rateLimit({ windowMs: 60_000, max: 60, key: (req) => String((req.user && req.user.id) || req.ip), message: 'Too many messages — slow down.' });
const reportLimiter = rateLimit({
  windowMs: 24 * 60 * 60_000,
  max: 5,
  key: (req) => String((req.user && req.user.id) || req.ip),
  message: 'You have submitted too many reports today. Contact support if this is urgent.',
});
const geocodeLimiter = rateLimit({ windowMs: 60_000, max: 30, message: 'Too many location lookups — try again in a minute.' });

// ---------- static assets ----------
app.use('/avatars', express.static(path.join(__dirname, 'public', 'avatars'), { maxAge: '7d' }));
app.use('/uploads', express.static(uploadsDir, { maxAge: '1h' }));
app.use(['/avatars', '/uploads'], (req, res) => res.sendStatus(404));

// ---------- helpers ----------
const SESSION_MAX_AGE = 7 * 24 * 60 * 60; // 7 days

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, sv: Number(user.session_version) || 0 },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function authCookie(token, maxAge = SESSION_MAX_AGE) {
  return `krave_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${IS_PROD ? '; Secure' : ''}`;
}

function setAuthCookie(res, token) {
  res.append('Set-Cookie', authCookie(token));
}

function clearAuthCookie(res) {
  res.append('Set-Cookie', authCookie('', 0));
}

// Only images we serve ourselves may be rendered. Accepting external URLs
// would let a user track the IP address of everyone who views their profile.
const MEDIA_URL_RE = /^\/(?:uploads|avatars)\/[A-Za-z0-9._-]+$/;

function safeMediaUrl(value) {
  const raw = String(value || '').trim();
  if (MEDIA_URL_RE.test(raw)) return raw;
  if (storage.driver !== 'r2' || !process.env.R2_PUBLIC_URL) return '';
  try {
    const candidate = new URL(raw);
    const publicBase = new URL(process.env.R2_PUBLIC_URL);
    const basePath = publicBase.pathname.replace(/\/+$/, '');
    const expectedPath = `${basePath}/uploads/`;
    if (candidate.origin !== publicBase.origin || candidate.search || candidate.hash || !candidate.pathname.startsWith(expectedPath)) return '';
    const objectPath = candidate.pathname.slice(expectedPath.length);
    if (!/^[A-Za-z0-9._-]+$/.test(objectPath)) return '';
    return candidate.toString();
  } catch { return ''; }
}

function tokenFromCookie(cookieHeader) {
  const m = String(cookieHeader || '').match(/(?:^|;\s*)krave_token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function extractToken(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  const cookie = tokenFromCookie(req.headers.cookie);
  if (cookie) return cookie;
  // Some embedded development previews strip Authorization and cookies at the
  // reverse proxy. Permit URL tokens only outside production for that fallback.
  if (!IS_PROD && req.query.token) return String(req.query.token);
  return null;
}

function accountIsSuspended(account) {
  if (!account || !Number(account.is_banned)) return false;
  if (!account.ban_until) return true; // legacy and permanent suspensions
  const expiry = new Date(account.ban_until).getTime();
  if (!Number.isFinite(expiry) || expiry > Date.now()) return true;
  db.run('UPDATE users SET is_banned = 0, ban_until = NULL, ban_reason = NULL, ban_set_by = NULL WHERE id = ? AND is_banned = 1 AND ban_until = ?', [account.id, account.ban_until]).catch(() => {});
  return false;
}

function suspensionMessage(account) {
  if (!account?.ban_until) return 'This account has been suspended. Contact support if you think this is a mistake.';
  const until = new Date(account.ban_until).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Australia/Melbourne' });
  return `This account is temporarily suspended until ${until} Melbourne time. Contact support if you think this is a mistake.`;
}

async function auth(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    const me = await db.get('SELECT id, age, email_verified_at, is_banned, ban_until, session_version FROM users WHERE id = ?', [req.user.id]).catch(() => null);
    if (!me) return res.status(401).json({ error: 'Account not found' });
    if (!me.email_verified_at) return res.status(403).json({ error: 'Please verify your email address before using KRAVE', code: 'EMAIL_NOT_VERIFIED' });
    if (!Number.isInteger(Number(me.age)) || Number(me.age) < 18) return res.status(403).json({ error: 'You must be 18 or older to use KRAVE' });
    if (accountIsSuspended(me)) return res.status(403).json({ error: suspensionMessage(me) });
    if ((Number(me.session_version) || 0) !== (Number(req.user.sv) || 0)) {
      return res.status(401).json({ error: 'Invalid session' });
    }
    db.run("UPDATE users SET last_active = datetime('now') WHERE id = ?", [req.user.id]).catch(() => {});
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid session' });
  }
}

function recentAuth(req, res, next) {
  const issuedAtMs = Number(req.user?.iat) * 1000;
  if (!issuedAtMs || Date.now() - issuedAtMs > 15 * 60_000) {
    return res.status(403).json({ error: 'For security, please sign in again before managing passkeys.', code: 'RECENT_AUTH_REQUIRED' });
  }
  next();
}

function webauthnConfig(req) {
  const configuredUrl = process.env.APP_URL || (IS_PROD ? 'https://kraveapp.date' : '');
  let appOrigin = '';
  let rpId = process.env.WEBAUTHN_RP_ID || '';
  try {
    if (configuredUrl) {
      const parsed = new URL(configuredUrl);
      appOrigin = parsed.origin;
      if (!rpId) rpId = parsed.hostname;
    }
  } catch { /* fall back to request host in development */ }
  const configuredOrigins = (process.env.WEBAUTHN_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean);
  const requestOrigin = `${req.protocol}://${req.get('host')}`;
  const expectedOrigins = configuredOrigins.length
    ? configuredOrigins
    : [appOrigin || requestOrigin];
  if (!IS_PROD) {
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3000', 'http://127.0.0.1:3000']) {
      if (!expectedOrigins.includes(origin)) expectedOrigins.push(origin);
    }
  }
  if (!rpId) {
    try { rpId = new URL(requestOrigin).hostname; } catch { rpId = 'localhost'; }
  }
  return { rpId, expectedOrigins };
}

async function saveWebAuthnChallenge({ flowId, userId = null, ceremony, challenge }) {
  await db.run("DELETE FROM webauthn_challenges WHERE created_at < datetime('now', '-10 minutes')");
  await db.run('INSERT INTO webauthn_challenges (flow_id, user_id, ceremony, challenge) VALUES (?, ?, ?, ?)', [flowId, userId, ceremony, challenge]);
}

async function consumeWebAuthnChallenge(flowId, ceremony) {
  if (typeof flowId !== 'string' || !/^[a-f0-9]{64}$/.test(flowId)) return null;
  const row = await db.get('DELETE FROM webauthn_challenges WHERE flow_id = ? AND ceremony = ? RETURNING *', [flowId, ceremony]);
  if (!row) return null;
  const createdAt = new Date(isoTime(row.created_at)).getTime();
  if (!Number.isFinite(createdAt) || Date.now() - createdAt > 5 * 60_000) return null;
  return row;
}

async function adminAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const me = await db.get('SELECT * FROM users WHERE id = ?', [payload.id]);
    if (!me || !isAdminUser(me)) return res.status(403).json({ error: 'Admin access required' });
    if ((Number(me.session_version) || 0) !== (Number(payload.sv) || 0)) {
      return res.status(401).json({ error: 'Invalid session' });
    }
    req.user = payload;
    req.adminUser = me;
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

function liveTokenFor(session, user, host = false) {
  const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
    identity: `user-${user.id}`,
    name: String(user.name || 'KRAVE member').slice(0, 60),
    ttl: '2h',
  });
  token.addGrant({
    roomJoin: true,
    room: session.room_name,
    canSubscribe: true,
    canPublish: host,
    canPublishSources: host ? [TrackSource.CAMERA, TrackSource.MICROPHONE] : [],
    canPublishData: false,
  });
  return token.toJwt();
}

async function terminateLiveSession(sessionId) {
  const session = await db.get("SELECT id, room_name FROM live_sessions WHERE id = ? AND status = 'live'", [sessionId]);
  if (!session) return null;
  if (livekitRoomService) await livekitRoomService.deleteRoom(session.room_name);
  await db.run("UPDATE live_sessions SET status = 'ended', ended_at = datetime('now') WHERE id = ? AND status = 'live'", [session.id]);
  return session;
}

async function disconnectLiveUser(userId) {
  if (!livekitRoomService) return;
  const hosted = await db.all("SELECT id FROM live_sessions WHERE host_id = ? AND status = 'live'", [userId]);
  for (const session of hosted) {
    try { await terminateLiveSession(session.id); }
    catch (error) { console.warn('[live] Could not end suspended host broadcast:', error.message); }
  }
  const viewerRooms = await db.all("SELECT room_name FROM live_sessions WHERE host_id <> ? AND status = 'live'", [userId]);
  await Promise.all(viewerRooms.map((room) => livekitRoomService.removeParticipant(room.room_name, `user-${userId}`).catch((error) => {
    if (!/participant.*not found|not found/i.test(error.message || '')) console.warn('[live] Could not disconnect suspended viewer:', error.message);
  })));
}

async function reconcileLiveSessions() {
  if (!livekitRoomService) return [];
  if (Date.now() - liveRoomCacheAt < 30_000) return liveRoomCache;
  if (liveReconcileInFlight) return liveReconcileInFlight;
  liveReconcileInFlight = (async () => {
    const sessions = await db.all("SELECT id, host_id, room_name, started_at FROM live_sessions WHERE status = 'live'");
    if (!sessions.length) return [];
    const rooms = await livekitRoomService.listRooms(sessions.map((session) => session.room_name));
    const activeRoomNames = new Set(rooms.map((room) => room.name));
    const roomByName = new Map(rooms.map((room) => [room.name, room]));
    for (const session of sessions) {
      const startedAt = new Date(isoTime(session.started_at)).getTime();
      if (!Number.isFinite(startedAt) || Date.now() - startedAt <= 90_000) continue;
      if (!activeRoomNames.has(session.room_name)) {
        await db.run("UPDATE live_sessions SET status = 'ended', ended_at = datetime('now') WHERE id = ? AND status = 'live'", [session.id]);
        continue;
      }
      try {
        const participants = await livekitRoomService.listParticipants(session.room_name);
        if (!participants.some((participant) => participant.identity === `user-${session.host_id}`)) {
          await livekitRoomService.deleteRoom(session.room_name).catch(() => {});
          await db.run("UPDATE live_sessions SET status = 'ended', ended_at = datetime('now') WHERE id = ? AND status = 'live'", [session.id]);
          activeRoomNames.delete(session.room_name);
          roomByName.delete(session.room_name);
        }
      } catch (error) { console.warn('[live] Could not verify broadcast host presence:', error.message); }
    }
    return rooms.filter((room) => activeRoomNames.has(room.name));
  })();
  try {
    liveRoomCache = await liveReconcileInFlight;
    liveRoomCacheAt = Date.now();
    return liveRoomCache;
  } finally { liveReconcileInFlight = null; }
}

async function publicUser(u, opts = {}) {
  if (!u) return null;
  let interests = [];
  try { interests = JSON.parse(u.interests || '[]'); } catch { interests = []; }
  const photos = (await db.all('SELECT url FROM photos WHERE user_id = ? ORDER BY position, id', [u.id]))
    .map((r) => safeMediaUrl(r.url))
    .filter(Boolean);
  const avatar = safeMediaUrl(u.avatar_url);
  const gallery = avatar && !photos.includes(avatar)
    ? [avatar, ...photos]
    : (photos.length ? photos : (avatar ? [avatar] : []));
  const lastActiveMs = u.last_active ? new Date(isoTime(u.last_active)).getTime() : 0;
  const isSelf = opts.self === true;
  let canSeePrivatePhotos = isSelf;
  if (!isSelf && opts.isMatch === true && Number.isInteger(Number(opts.viewerId)) && Number(opts.viewerId) !== Number(u.id)) {
    const viewerId = Number(opts.viewerId);
    canSeePrivatePhotos = !(await blockedIds(viewerId)).has(Number(u.id)) && await isMatch(viewerId, Number(u.id));
  }
  const privatePhotos = canSeePrivatePhotos
    ? await db.all('SELECT id, created_at FROM private_photos WHERE user_id = ? ORDER BY created_at ASC, id ASC', [u.id])
    : [];
  const showPresence = isSelf || opts.isMatch === true;
  const out = {
    id: u.id,
    name: u.name,
    age: u.age,
    gender: u.gender,
    bio: u.bio,
    interests,
    city: u.city,
    avatar_url: avatar || gallery[0] || '',
    photos: gallery,
    online: showPresence && lastActiveMs > 0 && Date.now() - lastActiveMs < 2 * 60 * 1000,
  };
  // Presence and the viewer's own "show me" preference are not public data.
  if (showPresence) out.last_active = isoTime(u.last_active);
  if (canSeePrivatePhotos) {
    out.private_photos = privatePhotos.map((photo) => ({ id: photo.id, url: `/api/private-photos/${photo.id}`, created_at: isoTime(photo.created_at) }));
  }
  if (isSelf) {
    out.show_me = u.show_me || 'everyone';
    out.is_hidden_from_discover = Boolean(u.is_hidden_from_discover);
  }
  return out;
}

function lastActiveMsOf(u) {
  return u && u.last_active ? new Date(isoTime(u.last_active)).getTime() : 0;
}

function isRecentlyActive(u) {
  const ms = lastActiveMsOf(u);
  return ms > 0 && Date.now() - ms < 2 * 60 * 1000;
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

async function isMatch(a, b) {
  const ab = await db.get("SELECT 1 AS ok FROM likes WHERE from_user = ? AND to_user = ? AND type = 'like'", [a, b]);
  if (!ab) return false;
  const ba = await db.get("SELECT 1 AS ok FROM likes WHERE from_user = ? AND to_user = ? AND type = 'like'", [b, a]);
  return !!ba;
}

function isAdminUser(userRow) {
  if (!userRow) return false;
  if (userRow.is_admin) return true;
  const admins = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return admins.includes(String(userRow.email || '').toLowerCase());
}

async function getNotificationPreferences(userId) {
  await db.run('INSERT INTO notification_preferences (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING', [userId]);
  return db.get('SELECT in_app, push, email FROM notification_preferences WHERE user_id = ?', [userId]);
}

async function sendPushToUser(userId, payload) {
  if (!PUSH_ENABLED) return;
  try {
    const subscriptions = await db.all('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?', [userId]);
    await Promise.all(subscriptions.map(async (row) => {
      try {
        await webPush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify(payload), { TTL: 3600 });
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', [row.endpoint]).catch(() => {});
        } else {
          console.warn(`[push] Delivery failed for user ${userId}: HTTP ${error.statusCode || 'unknown'}`);
        }
      }
    }));
  } catch (error) {
    console.warn('[push] Could not load notification subscriptions:', error.message);
  }
}

async function sendEmailNotification(userId, eventType, notification) {
  if (!process.env.RESEND_API_KEY) return;
  try {
    const prefs = await db.get('SELECT email FROM notification_preferences WHERE user_id = ?', [userId]);
    if (Number(prefs?.email) !== 1) return;
    const user = await db.get('SELECT email, email_verified_at FROM users WHERE id = ?', [userId]);
    if (!user?.email || !user.email_verified_at) return;
    const previous = await db.get('SELECT last_sent_at FROM notification_email_log WHERE user_id = ? AND event_type = ?', [userId, eventType]);
    if (previous?.last_sent_at && Date.now() - new Date(isoTime(previous.last_sent_at)).getTime() < 15 * 60_000) return;
    await db.run(
      `INSERT INTO notification_email_log (user_id, event_type, last_sent_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(user_id, event_type) DO UPDATE SET last_sent_at = excluded.last_sent_at`,
      [userId, eventType]
    );
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || 'KRAVE <noreply@localhost>',
        to: [user.email],
        subject: `KRAVE: ${notification.title}`,
        text: `${notification.body}\n\nOpen KRAVE: ${process.env.APP_URL || 'https://kraveapp.date'}/?tab=profile\n\nManage notification preferences in Profile.`,
      }),
    });
    if (!response.ok) console.warn(`[email-notification] Resend returned HTTP ${response.status}`);
  } catch (error) {
    console.warn('[email-notification] Delivery failed:', error.message);
  }
}

async function deliverUserNotification(userId, eventType, notification) {
  const prefs = await db.get('SELECT push, email FROM notification_preferences WHERE user_id = ?', [userId]);
  if (Number(prefs?.push) === 1) void sendPushToUser(userId, notification);
  if (Number(prefs?.email) === 1) void sendEmailNotification(userId, eventType, notification);
}

async function notifyAdminsOfReport() {
  const users = await db.all('SELECT id, email, is_admin FROM users');
  const admins = users.filter(isAdminUser);
  const notification = { type: 'admin-report', title: 'New safety report', body: 'A member report needs review.', url: '/?tab=profile' };
  for (const admin of admins) {
    io.to(`user:${admin.id}`).emit('admin:report:new', notification);
    void deliverUserNotification(admin.id, 'report', notification);
  }
}

// "Show me" is a mutual preference: people only appear to viewers whose gender
// they are interested in, and viewers only see the gender they asked for.
function showMeAllows(showMe, gender) {
  const pref = showMe || 'everyone';
  if (pref === 'everyone') return true;
  const g = String(gender || '').toLowerCase();
  if (pref === 'women') return g === 'female';
  if (pref === 'men') return g === 'male';
  if (pref === 'nonbinary') return g === 'non-binary' || g === 'nonbinary';
  return true;
}

async function sendVerificationEmail(toEmail, verifyUrl) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || 'KRAVE <noreply@localhost>';
  if (!key) {
    if (IS_PROD) console.error('[email-verification] RESEND_API_KEY is missing; verification email was not sent');
    else console.log(`[email-verification] dev-only verification link to=${toEmail}: ${verifyUrl}`);
    return false;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [toEmail],
        subject: 'Verify your KRAVE email',
        html: `<p>Welcome to KRAVE!</p><p>Verify your email address to finish creating your account:</p><p><a href="${verifyUrl}">Verify my email</a></p><p>This link expires in 24 hours. If you did not create a KRAVE account, you can ignore this email.</p>`,
      }),
    });
    if (!res.ok) {
      console.error('[email-verification] Resend failed:', res.status, await res.text().catch(() => ''));
      return false;
    }
    return true;
  } catch (err) {
    console.error('[email-verification] email error:', err.message);
    return false;
  }
}

async function issueEmailVerification(user) {
  const raw = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
  const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await db.run('UPDATE email_verification_tokens SET used = 1 WHERE user_id = ? AND used = 0', [user.id]);
  await db.run('INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [user.id, tokenHash, expires]);
  const base = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  return sendVerificationEmail(user.email, `${base}/#verify=${raw}`);
}

async function sendResetEmail(toEmail, resetUrl) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || 'KRAVE <noreply@localhost>';
  if (!key) {
    if (IS_PROD) {
      console.error('[password-reset] RESEND_API_KEY is missing; reset email was not sent');
    } else {
      console.log(`[password-reset] dev-only reset link to=${toEmail}: ${resetUrl}`);
    }
    return;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from, to: [toEmail],
        subject: 'Reset your KRAVE password',
        html: `<p>Hi,</p><p>Tap below to reset your KRAVE password (link expires in 1 hour):</p><p><a href="${resetUrl}">${resetUrl}</a></p><p>If you didn't request this, ignore this email.</p>`,
      }),
    });
    if (!res.ok) console.error('[password-reset] Resend failed:', res.status, await res.text().catch(() => ''));
  } catch (e) {
    console.error('[password-reset] email error:', e.message);
  }
}

// ---------- geocoding (OpenStreetMap Nominatim) ----------
const NOMINATIM_URL = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';

const geocodeCache = new Map();
let lastGeocodeAt = 0;
let geocodeQueue = Promise.resolve();

function geocodeLabel(data) {
  const a = (data && data.address) || {};
  const locality = a.suburb || a.neighbourhood || a.city_district || a.town || a.village || a.city || a.municipality || a.county || a.state_district;
  const region = a.state || a.region;
  const label = [locality, region].filter(Boolean).join(', ');
  if (label) return label;
  const display = String((data && data.display_name) || (data && data.name) || '').trim();
  return display ? display.split(',').slice(0, 2).join(',').trim() : '';
}

function geocodeFetch(path) {
  const run = geocodeQueue.then(async () => {
    const cached = geocodeCache.get(path);
    if (cached && cached.expires > Date.now()) return cached.value;
    // Nominatim's usage policy allows at most one request per second.
    const wait = Math.max(0, 1100 - (Date.now() - lastGeocodeAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastGeocodeAt = Date.now();
    const res = await fetch(`${NOMINATIM_URL}${path}`, {
      headers: {
        'User-Agent': 'KRAVE/1.0 (+https://kraveapp.date)',
        'Accept-Language': 'en',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Geocoder returned ${res.status}`);
    const data = await res.json();
    if (geocodeCache.size > 1000) geocodeCache.clear();
    geocodeCache.set(path, { value: data, expires: Date.now() + 24 * 60 * 60 * 1000 });
    return data;
  });
  geocodeQueue = run.catch(() => {});
  return run;
}

// Only accept town/suburb/city results, not POIs that happen to share a name
// (e.g. "Sydney" matching "Sydney Road Community School" inside Melbourne).
const SETTLEMENT_TYPES = new Set(['city', 'town', 'suburb', 'village', 'hamlet', 'neighbourhood', 'quarter', 'borough', 'municipality', 'locality', 'administrative']);

function pickLocality(data) {
  if (!Array.isArray(data)) return null;
  return data.find((hit) => {
    if (!hit) return false;
    const isSettlement = hit.category === 'place' || (hit.category === 'boundary' && hit.type === 'administrative');
    return isSettlement && (!hit.addresstype || SETTLEMENT_TYPES.has(hit.addresstype));
  }) || null;
}

function toPlace(hit, fallback) {
  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { label: geocodeLabel(hit) || fallback, lat, lng };
}

async function searchPlace(query) {
  const common = `format=jsonv2&addressdetails=1&countrycodes=au&q=${encodeURIComponent(query)}`;
  const data = await geocodeFetch(`/search?${common}&limit=5`);
  const hit = pickLocality(data);
  return hit ? toPlace(hit, query) : null;
}

async function reversePlace(lat, lng) {
  const data = await geocodeFetch(`/reverse?format=jsonv2&addressdetails=1&zoom=14&lat=${lat}&lon=${lng}`);
  if (!data || data.error) return null;
  const rlat = Number(data.lat);
  const rlng = Number(data.lon);
  return {
    label: geocodeLabel(data) || 'Current location',
    lat: Number.isFinite(rlat) ? rlat : lat,
    lng: Number.isFinite(rlng) ? rlng : lng,
  };
}

// Resolve a signup/profile location to coordinates. Open Australia-wide.
async function resolveLocation({ lat, lng, city }) {
  let la = lat != null && lat !== '' ? Number(lat) : null;
  let ln = lng != null && lng !== '' ? Number(lng) : null;
  let label = city != null ? String(city).trim().slice(0, 80) : '';

  if (!Number.isFinite(la) || !Number.isFinite(ln)) {
    if (!label) return { error: 'Add your suburb so we can show you people nearby' };
    try {
      const place = await searchPlace(label);
      if (!place) return { error: 'We could not find that location — try a nearby suburb' };
      la = place.lat;
      ln = place.lng;
      if (!label || label === 'Current location') label = place.label;
    } catch (e) {
      console.error('[geocode] signup:', e.message);
      return { error: 'Location lookup is unavailable right now — try again in a moment' };
    }
  }

  if (!label) {
    try {
      const place = await reversePlace(la, ln);
      if (place) label = place.label;
    } catch { /* coordinates are enough */ }
  }

  return { lat: la, lng: ln, city: label || '' };
}

// Passwordless demo access is intentionally development-only. Production cannot reach it.
app.post('/api/auth/demo', ah(async (req, res) => {
  if (!DEMO_AUTH_ENABLED) return res.sendStatus(404);
  const user = await db.get('SELECT * FROM users WHERE email = ?', ['demo@kraveapp.date']);
  if (!user || !user.email_verified_at) return res.status(404).json({ error: 'The demo profile is not available' });
  const token = signToken(user);
  setAuthCookie(res, token);
  res.json({ token, user: await publicUser(user, { self: true }) });
}));

// ---------- auth routes ----------
app.post('/api/auth/register', authLimiter, ah(async (req, res) => {
  const { email, password, name, age, gender, bio, interests, lat, lng, city, show_me, ageConfirmed, termsAccepted } = req.body || {};
  if (!email || !password || !name) return res.status(400).json({ error: 'Email, password and name are required' });
  if (ageConfirmed !== true) return res.status(400).json({ error: 'You must confirm that you are 18 or older' });
  if (termsAccepted !== true) return res.status(400).json({ error: 'You must accept the Terms of Service and Privacy Policy' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address looks invalid' });
  const ageNum = age != null && age !== '' ? Number(age) : NaN;
  if (!Number.isInteger(ageNum) || ageNum < 18 || ageNum > 99) return res.status(400).json({ error: 'You must be 18 or older to use KRAVE' });

  const existing = await db.get('SELECT id FROM users WHERE email = ?', [email.toLowerCase()]);
  if (existing) return res.status(409).json({ error: 'An account with that email already exists' });

  const loc = await resolveLocation({ lat, lng, city });
  if (loc.error) return res.status(400).json({ error: loc.error });

  const info = await db.run(
    `INSERT INTO users (email, password_hash, name, age, gender, bio, interests, lat, lng, city, show_me, legal_accepted_at,
      age_confirmed_at, terms_accepted_at, privacy_accepted_at, terms_version, privacy_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), datetime('now'), datetime('now'), ?, ?)`,
    [
      email.toLowerCase(),
      bcrypt.hashSync(password, BCRYPT_ROUNDS),
      String(name).slice(0, 60),
      ageNum,
      gender || '',
      bio || '',
      JSON.stringify(Array.isArray(interests) ? interests : []),
      loc.lat,
      loc.lng,
      loc.city,
      ['everyone', 'women', 'men', 'nonbinary'].includes(show_me) ? show_me : 'everyone',
      LEGAL_VERSION,
      LEGAL_VERSION,
    ]
  );
  const user = await db.get('SELECT * FROM users WHERE id = ?', [info.lastInsertRowid]);
  const emailSent = await issueEmailVerification(user);
  res.status(201).json({ verificationRequired: true, email: user.email, emailSent });
}));

app.post('/api/auth/passkey/options', authLimiter, ah(async (req, res) => {
  const { rpId } = webauthnConfig(req);
  const options = await generateAuthenticationOptions({ rpID: rpId, allowCredentials: [], userVerification: 'required' });
  const flowId = crypto.randomBytes(32).toString('hex');
  await saveWebAuthnChallenge({ flowId, ceremony: 'authentication', challenge: options.challenge });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ flowId, options });
}));

app.post('/api/auth/passkey/verify', authLimiter, ah(async (req, res) => {
  const { flowId, response } = req.body || {};
  const challenge = await consumeWebAuthnChallenge(flowId, 'authentication');
  if (!challenge || !response?.id) return res.status(400).json({ error: 'Passkey sign-in expired or invalid. Please try again.' });
  const stored = await db.get('SELECT * FROM passkeys WHERE credential_id = ?', [response.id]);
  if (!stored) return res.status(401).json({ error: 'No matching passkey was found. Try another sign-in method.' });
  let transports = [];
  try { transports = JSON.parse(stored.transports || '[]'); } catch { transports = []; }
  try {
    const { rpId, expectedOrigins } = webauthnConfig(req);
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: rpId,
      requireUserVerification: true,
      credential: {
        id: stored.credential_id,
        publicKey: Buffer.from(stored.public_key, 'base64url'),
        counter: Number(stored.counter) || 0,
        transports,
      },
    });
    if (!verification.verified) return res.status(401).json({ error: 'Passkey sign-in could not be verified.' });
    const counterUpdate = await db.run("UPDATE passkeys SET counter = ?, last_used_at = datetime('now') WHERE credential_id = ? AND counter <= ?", [verification.authenticationInfo.newCounter, stored.credential_id, verification.authenticationInfo.newCounter]);
    if (!counterUpdate.changes) return res.status(401).json({ error: 'Passkey sign-in could not be verified.' });
    const user = await db.get('SELECT * FROM users WHERE id = ?', [stored.user_id]);
    if (!user) return res.status(401).json({ error: 'Account not found' });
    if (!user.email_verified_at) return res.status(403).json({ error: 'Please verify your email address before logging in', code: 'EMAIL_NOT_VERIFIED' });
    if (!Number.isInteger(Number(user.age)) || Number(user.age) < 18) return res.status(403).json({ error: 'You must be 18 or older to use KRAVE' });
    if (accountIsSuspended(user)) return res.status(403).json({ error: suspensionMessage(user) });
    const token = signToken(user);
    setAuthCookie(res, token);
    res.json({ token, user: await publicUser(user, { self: true }) });
  } catch (error) {
    console.warn('[passkey] Authentication verification failed:', error.message);
    res.status(401).json({ error: 'Passkey sign-in could not be verified.' });
  }
}));

app.post('/api/auth/login', authLimiter, ah(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
  const user = await db.get('SELECT * FROM users WHERE email = ?', [email.toLowerCase()]);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (!user.email_verified_at) {
    return res.status(403).json({ error: 'Please verify your email address before logging in. Check your inbox for the verification link.', code: 'EMAIL_NOT_VERIFIED' });
  }
  if (!Number.isInteger(Number(user.age)) || Number(user.age) < 18) {
    return res.status(403).json({ error: 'You must be 18 or older to use KRAVE' });
  }
  if (accountIsSuspended(user)) return res.status(403).json({ error: suspensionMessage(user) });
  const token = signToken(user);
  setAuthCookie(res, token);
  res.json({ token, user: await publicUser(user, { self: true }) });
}));

// ---------- Google sign-in / signup ----------
async function verifyGoogleCredential(credential) {
  if (!googleClient) throw new Error('Google sign-in is not configured');
  const ticket = await googleClient.verifyIdToken({
    idToken: String(credential),
    audience: GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  if (!payload || !payload.sub || !payload.email || payload.email_verified !== true) {
    throw new Error('Google did not return a verified email address');
  }
  return payload;
}

app.post('/api/auth/google', authLimiter, ah(async (req, res) => {
  if (!GOOGLE_AUTH_ENABLED) return res.status(503).json({ error: 'Google sign-in is currently disabled' });
  if (!googleClient) return res.status(503).json({ error: 'Google sign-in is not configured' });
  const { credential, name, age, gender, bio, interests, lat, lng, city, show_me, ageConfirmed, termsAccepted } = req.body || {};
  if (!credential) return res.status(400).json({ error: 'Missing Google credential' });

  let payload;
  try {
    payload = await verifyGoogleCredential(credential);
  } catch {
    return res.status(401).json({ error: 'Google sign-in failed — please try again' });
  }

  const email = String(payload.email).toLowerCase();
  let user = await db.get('SELECT * FROM users WHERE google_sub = ?', [payload.sub]);
  if (!user) user = await db.get('SELECT * FROM users WHERE email = ?', [email]);

  if (user) {
    // Google's verified claim proves control of this address and may link/verify an existing account.
    if (!user.google_sub || !user.email_verified_at) {
      await db.run('UPDATE users SET google_sub = COALESCE(google_sub, ?), email_verified_at = COALESCE(email_verified_at, datetime(\'now\')) WHERE id = ?', [payload.sub, user.id]);
      if (!user.google_sub) user.google_sub = payload.sub;
      user.email_verified_at = new Date().toISOString();
    }
    if (accountIsSuspended(user)) return res.status(403).json({ error: suspensionMessage(user) });
    if (!Number.isInteger(Number(user.age)) || Number(user.age) < 18) {
      return res.status(403).json({ error: 'You must be 18 or older to use KRAVE' });
    }
    const token = signToken(user);
    setAuthCookie(res, token);
    return res.json({ token, user: await publicUser(user, { self: true }) });
  }

  // New account: the client must collect the 18+ profile details before we create it.
  const profile = {
    email,
    name: String(payload.name || '').slice(0, 60),
    picture: payload.picture || '',
  };
  if (age == null || age === '') return res.json({ needsProfile: true, profile });
  if (ageConfirmed !== true) return res.status(400).json({ error: 'You must confirm that you are 18 or older' });
  if (termsAccepted !== true) return res.status(400).json({ error: 'You must accept the Terms of Service and Privacy Policy' });

  const ageNum = Number(age);
  if (!Number.isInteger(ageNum) || ageNum < 18 || ageNum > 99) {
    return res.status(400).json({ error: 'You must be 18 or older to use KRAVE' });
  }

  const loc = await resolveLocation({ lat, lng, city });
  if (loc.error) return res.status(400).json({ error: loc.error });

  const info = await db.run(
    `INSERT INTO users (email, password_hash, google_sub, name, age, gender, bio, interests, lat, lng, city, show_me, legal_accepted_at,
      email_verified_at, age_confirmed_at, terms_accepted_at, privacy_accepted_at, terms_version, privacy_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), datetime('now'), datetime('now'), datetime('now'), ?, ?)`,
    [
      email,
      bcrypt.hashSync(require('crypto').randomBytes(32).toString('hex'), BCRYPT_ROUNDS),
      payload.sub,
      String(name || profile.name || 'KRAVE user').slice(0, 60),
      ageNum,
      gender || '',
      bio || '',
      JSON.stringify(Array.isArray(interests) ? interests : []),
      loc.lat,
      loc.lng,
      loc.city,
      ['everyone', 'women', 'men', 'nonbinary'].includes(show_me) ? show_me : 'everyone',
      LEGAL_VERSION,
      LEGAL_VERSION,
    ]
  );
  const created = await db.get('SELECT * FROM users WHERE id = ?', [info.lastInsertRowid]);
  const token = signToken(created);
  setAuthCookie(res, token);
  res.json({ token, user: await publicUser(created, { self: true }) });
}));

// ---------- email verification ----------
app.post('/api/auth/verify', ah(async (req, res) => {
  const rawToken = String((req.body || {}).token || '');
  if (!/^[a-f0-9]{64}$/i.test(rawToken)) return res.status(400).json({ error: 'This verification link is invalid or expired. Request a new one.' });
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const row = await db.get('SELECT * FROM email_verification_tokens WHERE token_hash = ? AND used = 0', [tokenHash]);
  if (!row) return res.status(400).json({ error: 'This verification link is invalid or has already been used. Request a new one.' });
  const expiresAt = new Date(row.expires_at).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await db.run('UPDATE email_verification_tokens SET used = 1 WHERE id = ?', [row.id]);
    return res.status(400).json({ error: 'This verification link has expired. Request a new one.' });
  }
  const consumed = await db.run('UPDATE email_verification_tokens SET used = 1 WHERE id = ? AND used = 0', [row.id]);
  if (!consumed.changes) return res.status(400).json({ error: 'This verification link has already been used. Request a new one.' });
  await db.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime(\'now\')) WHERE id = ?', [row.user_id]);
  await db.run('UPDATE email_verification_tokens SET used = 1 WHERE user_id = ? AND used = 0', [row.user_id]);
  res.json({ ok: true });
}));

app.post('/api/auth/verify/resend', verificationLimiter, verificationEmailLimiter, ah(async (req, res) => {
  const email = typeof (req.body || {}).email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    const user = await db.get('SELECT id, email, email_verified_at FROM users WHERE email = ?', [email]);
    if (user && !user.email_verified_at) await issueEmailVerification(user);
  }
  res.json({ ok: true, message: 'If that account needs verification, a new email will be sent.' });
}));

// ---------- password reset ----------
app.post('/api/auth/forgot', authLimiter, ah(async (req, res) => {
  const { email } = req.body || {};
  // Always return ok (don't leak whether email exists)
  if (email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    const user = await db.get('SELECT * FROM users WHERE email = ?', [email.toLowerCase()]);
    if (user) {
      const crypto = require('crypto');
      const raw = crypto.randomBytes(32).toString('hex');
      const hash = crypto.createHash('sha256').update(raw).digest('hex');
      const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      await db.run('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0', [user.id]).catch(() => {});
      await db.run('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [user.id, hash, expires]);
      const base = (process.env.APP_URL || '').replace(/\/$/, '');
      const url = base ? `${base}/#reset=${raw}` : `/#reset=${raw}`;
      await sendResetEmail(user.email, url);
    }
  }
  res.json({ ok: true });
}));

app.post('/api/auth/reset', authLimiter, ah(async (req, res) => {
  const { token, password } = req.body || {};
  if (!token || !password) return res.status(400).json({ error: 'Token and new password are required' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  const crypto = require('crypto');
  const hash = crypto.createHash('sha256').update(String(token)).digest('hex');
  const row = await db.get('SELECT * FROM password_resets WHERE token_hash = ? AND used = 0', [hash]);
  if (!row) return res.status(400).json({ error: 'This reset link is invalid or has been used' });
  const exp = new Date(row.expires_at).getTime();
  if (Number.isFinite(exp) && exp < Date.now()) return res.status(400).json({ error: 'This reset link has expired — request a new one' });
  await db.run('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?', [bcrypt.hashSync(password, BCRYPT_ROUNDS), row.user_id]);
  await db.run('UPDATE password_resets SET used = 1 WHERE id = ?', [row.id]);
  res.json({ ok: true });
}));

app.get('/api/passkeys', auth, ah(async (req, res) => {
  const rows = await db.all('SELECT credential_id, label, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at ASC', [req.user.id]);
  res.setHeader('Cache-Control', 'no-store');
  res.json(rows.map((row) => ({ ...row, created_at: isoTime(row.created_at), last_used_at: isoTime(row.last_used_at) })));
}));

app.post('/api/passkeys/registration/options', auth, recentAuth, writeLimiter, ah(async (req, res) => {
  const user = await db.get('SELECT id, email, name FROM users WHERE id = ?', [req.user.id]);
  const existing = await db.all('SELECT credential_id, transports FROM passkeys WHERE user_id = ?', [req.user.id]);
  if (existing.length >= 10) return res.status(400).json({ error: 'You can save up to 10 passkeys on your account' });
  const { rpId } = webauthnConfig(req);
  const userId = crypto.createHash('sha256').update(`${JWT_SECRET}:webauthn:${user.id}`).digest().subarray(0, 32);
  const options = await generateRegistrationOptions({
    rpName: 'KRAVE App',
    rpID: rpId,
    userID: userId,
    userName: user.email,
    userDisplayName: user.name || user.email,
    attestationType: 'none',
    excludeCredentials: existing.map((credential) => {
      let transports = [];
      try { transports = JSON.parse(credential.transports || '[]'); } catch { transports = []; }
      return { id: credential.credential_id, transports };
    }),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  const flowId = crypto.randomBytes(32).toString('hex');
  await saveWebAuthnChallenge({ flowId, userId: req.user.id, ceremony: 'registration', challenge: options.challenge });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ flowId, options });
}));

app.post('/api/passkeys/registration/verify', auth, recentAuth, writeLimiter, ah(async (req, res) => {
  const { flowId, response, label } = req.body || {};
  const challenge = await consumeWebAuthnChallenge(flowId, 'registration');
  if (!challenge || Number(challenge.user_id) !== Number(req.user.id)) return res.status(400).json({ error: 'Passkey setup expired or invalid. Please try again.' });
  const cleanLabel = typeof label === 'string' ? label.trim() : '';
  if (!cleanLabel || cleanLabel.length > 60) return res.status(400).json({ error: 'Passkey name must be between 1 and 60 characters' });
  if (!response) return res.status(400).json({ error: 'Passkey response is required' });
  const { rpId, expectedOrigins } = webauthnConfig(req);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: rpId,
      requireUserVerification: true,
    });
  } catch (error) {
    console.warn('[passkey] Registration verification failed:', error.message);
    return res.status(400).json({ error: 'Passkey could not be verified. Please try again.' });
  }
  if (!verification.verified || !verification.registrationInfo) return res.status(400).json({ error: 'Passkey could not be verified. Please try again.' });
  const credential = verification.registrationInfo.credential;
  const duplicate = await db.get('SELECT user_id FROM passkeys WHERE credential_id = ?', [credential.id]);
  if (duplicate) return res.status(409).json({ error: 'This passkey is already saved to a KRAVE account' });
  const existingCount = await db.get('SELECT COUNT(*) AS count FROM passkeys WHERE user_id = ?', [req.user.id]);
  if (Number(existingCount?.count) >= 10) return res.status(400).json({ error: 'You can save up to 10 passkeys on your account' });
  const transports = credential.transports || response.response?.transports || [];
  await db.run(
    'INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, label) VALUES (?, ?, ?, ?, ?, ?)',
    [credential.id, req.user.id, Buffer.from(credential.publicKey).toString('base64url'), credential.counter, JSON.stringify(transports), cleanLabel]
  );
  res.json({ ok: true, passkey: { id: credential.id, label: cleanLabel } });
}));

app.delete('/api/passkeys', auth, recentAuth, writeLimiter, ah(async (req, res) => {
  const credentialId = typeof req.body?.credentialId === 'string' ? req.body.credentialId : '';
  if (!credentialId || credentialId.length > 1024) return res.status(400).json({ error: 'Choose a valid passkey' });
  const result = await db.run('DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?', [credentialId, req.user.id]);
  if (!result.changes) return res.status(404).json({ error: 'Passkey not found on this account' });
  res.json({ ok: true });
}));

app.post('/api/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

// ---------- account deletion ----------
app.delete('/api/me', auth, ah(async (req, res) => {
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });
  await disconnectLiveUser(me.id);
  const photos = await db.all('SELECT url FROM photos WHERE user_id = ?', [me.id]).catch(() => []);
  const privatePhotos = await db.all('SELECT storage_key FROM private_photos WHERE user_id = ?', [me.id]).catch(() => []);
  const messageImages = await db.all('SELECT DISTINCT image_key FROM messages WHERE (sender_id = ? OR receiver_id = ?) AND image_key IS NOT NULL', [me.id, me.id]).catch(() => []);
  const photoUrls = new Set(photos.map((photo) => photo.url).filter(Boolean));
  for (const url of photoUrls) await storage.deletePhoto(url);
  if (me.avatar_url && !photoUrls.has(me.avatar_url)) await storage.deletePhoto(me.avatar_url);
  for (const row of privatePhotos) await storage.deletePrivateMedia(row.storage_key);
  for (const row of messageImages) await storage.deletePrivateMedia(row.image_key);
  await db.run('DELETE FROM users WHERE id = ?', [me.id]);
  res.json({ ok: true });
}));

// ---------- admin (reports moderation) ----------
app.get('/api/admin/reports', adminAuth, ah(async (req, res) => {
  const rows = await db.all(
    `SELECT r.*, ru.name AS reporter_name, ru.email AS reporter_email,
            tu.name AS reported_name, tu.email AS reported_email, tu.age AS reported_age,
            tu.city AS reported_city, tu.avatar_url AS reported_avatar_url,
            tu.is_banned AS reported_is_banned, tu.ban_until AS reported_ban_until,
            tu.ban_reason AS reported_ban_reason
     FROM reports r
     JOIN users ru ON ru.id = r.reporter_id
     JOIN users tu ON tu.id = r.reported_id
     ORDER BY r.resolved ASC, r.created_at DESC LIMIT 200`
  );
  res.json(rows.map((r) => ({
    ...r,
    created_at: isoTime(r.created_at),
    reported_ban_until: isoTime(r.reported_ban_until),
    reported_is_banned: accountIsSuspended({ id: r.reported_id, is_banned: r.reported_is_banned, ban_until: r.reported_ban_until }),
  })));
}));

app.get('/api/admin/support-requests', adminAuth, ah(async (req, res) => {
  const rows = await db.all('SELECT * FROM support_requests ORDER BY CASE WHEN status = \'open\' THEN 0 ELSE 1 END, created_at DESC LIMIT 200');
  res.json(rows.map((row) => ({ ...row, created_at: isoTime(row.created_at) })));
}));

app.post('/api/admin/support-requests/:id/resolve', adminAuth, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid request id' });
  const result = await db.run("UPDATE support_requests SET status = 'resolved' WHERE id = ?", [id]);
  if (!result.changes) return res.status(404).json({ error: 'Support request not found' });
  res.json({ ok: true });
}));

app.delete('/api/admin/support-requests/:id', adminAuth, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid request id' });
  const result = await db.run('DELETE FROM support_requests WHERE id = ?', [id]);
  if (!result.changes) return res.status(404).json({ error: 'Support request not found' });
  res.json({ ok: true });
}));

app.post('/api/admin/reports/:id/resolve', adminAuth, ah(async (req, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId < 1) return res.status(400).json({ error: 'Invalid report id' });
  const result = await db.run('UPDATE reports SET resolved = 1 WHERE id = ?', [reportId]);
  if (!result.changes) return res.status(404).json({ error: 'Report not found' });
  res.json({ ok: true });
}));

app.get('/api/admin/users', adminAuth, ah(async (req, res) => {
  const query = String(req.query.q || '').trim().slice(0, 100);
  if (query.length < 2) return res.status(400).json({ error: 'Enter at least two characters or a user ID to search' });
  const pattern = `%${query.toLowerCase()}%`;
  const rows = await db.all(
    `SELECT id, email, name, bio, age, city, avatar_url, is_admin, is_banned, ban_until, ban_reason, created_at, last_active
     FROM users
     WHERE is_ai = 0 AND (LOWER(email) LIKE ? OR LOWER(name) LIKE ? OR CAST(id AS TEXT) = ?)
     ORDER BY created_at DESC LIMIT 50`,
    [pattern, pattern, query]
  );
  res.json(rows.map((user) => ({
    ...user,
    avatar_url: safeMediaUrl(user.avatar_url),
    created_at: isoTime(user.created_at),
    last_active: isoTime(user.last_active),
    online: onlineUsers.has(Number(user.id)),
    ban_until: isoTime(user.ban_until),
    is_banned: accountIsSuspended(user),
    is_admin: isAdminUser(user),
  })));
}));

app.get('/api/admin/users/all', adminAuth, ah(async (req, res) => {
  const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
  const pageSize = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 50));
  const [count, rows] = await Promise.all([
    db.get('SELECT COUNT(*) AS total FROM users WHERE is_ai = 0'),
    db.all(
      `SELECT id, email, name, bio, age, city, avatar_url, is_admin, is_banned, ban_until, ban_reason, created_at, last_active
       FROM users WHERE is_ai = 0 ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [pageSize, (page - 1) * pageSize]
    ),
  ]);
  res.json({
    users: rows.map((user) => ({
      ...user,
      avatar_url: safeMediaUrl(user.avatar_url),
      created_at: isoTime(user.created_at),
      last_active: isoTime(user.last_active),
      online: onlineUsers.has(Number(user.id)),
      ban_until: isoTime(user.ban_until),
      is_banned: accountIsSuspended(user),
      is_admin: isAdminUser(user),
    })),
    total: Number(count.total) || 0,
    page,
    pageSize,
  });
}));

function parseAiAgentInterests(value) {
  const source = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(source.map((item) => String(item).trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
}

function serializeAiAgent(user) {
  let interests = [];
  try { interests = JSON.parse(user.interests || '[]'); } catch { interests = []; }
  return {
    id: Number(user.id),
    is_ai: true,
    name: user.name,
    age: Number(user.age),
    gender: user.gender || '',
    show_me: user.show_me || 'everyone',
    bio: user.bio || '',
    interests,
    city: user.city || '',
    avatar_url: safeMediaUrl(user.avatar_url),
    operator_notes: user.ai_operator_notes || '',
    reply_instructions: user.ai_reply_instructions || '',
    active: Number(user.is_hidden_from_discover) !== 1,
    created_at: isoTime(user.created_at),
  };
}

app.get('/api/admin/ai-settings', adminAuth, ah(async (req, res) => {
  const settings = await readAiSettings();
  res.setHeader('Cache-Control', 'no-store');
  res.json(publicAiSettings(settings));
}));

app.put('/api/admin/ai-settings', adminAuth, writeLimiter, ah(async (req, res) => {
  const body = req.body || {};
  const current = await readAiSettings();
  const next = { ...current };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return res.status(400).json({ error: 'AI enabled must be true or false' });
    next.enabled = body.enabled;
  }
  if (body.providerType !== undefined) {
    if (!['openai-compatible', 'ollama'].includes(body.providerType)) return res.status(400).json({ error: 'Choose an available provider type' });
    next.providerType = body.providerType;
  }
  if (body.baseUrl !== undefined) {
    const baseUrl = String(body.baseUrl || '').trim();
    if (!isValidProviderBaseUrl(baseUrl, next.providerType)) {
      return res.status(400).json({ error: 'Provider URL is invalid or uses an unsupported protocol for this provider' });
    }
    next.baseUrl = baseUrl;
  }
  if (body.model !== undefined) {
    next.model = String(body.model || '').trim().slice(0, 120);
    if (!next.model) return res.status(400).json({ error: 'Model name is required' });
  }
  const numericLimits = {
    temperature: [0, 2, false],
    maxTokens: [1, 8192, true],
    maxContextMessages: [1, 50, true],
    timeoutSeconds: [1, 180, true],
    firstDelayMinSeconds: [0, 3600, true],
    firstDelayMaxSeconds: [0, 3600, true],
    activeDelayMinSeconds: [0, 3600, true],
    activeDelayMaxSeconds: [0, 3600, true],
    resumedDelayMinSeconds: [0, 3600, true],
    resumedDelayMaxSeconds: [0, 3600, true],
  };
  for (const [key, [min, max, integer]] of Object.entries(numericLimits)) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      return res.status(400).json({ error: `${key} must be ${integer ? 'an integer' : 'a number'} from ${min} to ${max}` });
    }
    next[key] = value;
  }
  for (const prefix of ['first', 'active', 'resumed']) {
    if (next[`${prefix}DelayMinSeconds`] > next[`${prefix}DelayMaxSeconds`]) {
      return res.status(400).json({ error: `${prefix} reply delay minimum cannot exceed its maximum` });
    }
  }
  const shouldWriteApiKey = body.clearApiKey === true || Boolean(String(body.apiKey || '').trim());
  if (body.apiKey !== undefined && String(body.apiKey).trim()) {
    const apiKey = String(body.apiKey).trim();
    if (apiKey.length > 4096) return res.status(400).json({ error: 'Provider key is too long' });
    next.apiKey = apiKey;
  } else if (body.clearApiKey === true) {
    next.apiKey = '';
  }
  const entries = Object.entries(next).filter(([key]) => key !== 'apiKey' || shouldWriteApiKey);
  for (const [key, value] of entries) {
    await db.run(
      'INSERT INTO ai_settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value',
      [key, String(value)]
    );
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(publicAiSettings(await readAiSettings()));
}));

app.get('/api/admin/ai-agents', adminAuth, ah(async (req, res) => {
  const rows = await db.all(
    `SELECT id, name, age, gender, show_me, bio, interests, city, avatar_url, ai_operator_notes, ai_reply_instructions, is_hidden_from_discover, created_at
     FROM users WHERE is_ai = 1 ORDER BY created_at DESC, id DESC`
  );
  res.setHeader('Cache-Control', 'no-store');
  res.json(rows.map(serializeAiAgent));
}));

app.post('/api/admin/ai-agents', adminAuth, writeLimiter, ah(async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim().slice(0, 60);
  const age = Number(body.age);
  const gender = String(body.gender || '').trim().slice(0, 30);
  const cityInput = String(body.city || '').trim().slice(0, 80);
  const bio = String(body.bio || '').trim().slice(0, 1000);
  const operatorNotes = String(body.operatorNotes || '').trim().slice(0, 5000);
  const replyInstructions = String(body.replyInstructions || '').trim().slice(0, 2000);
  const interests = parseAiAgentInterests(body.interests);
  const showMe = ['everyone', 'women', 'men', 'nonbinary'].includes(body.showMe) ? body.showMe : 'everyone';
  if (!name) return res.status(400).json({ error: 'Add a display name for the AI profile' });
  if (!Number.isInteger(age) || age < 18 || age > 99) return res.status(400).json({ error: 'Age must be an integer from 18 to 99' });
  if (!['', 'female', 'male', 'non-binary'].includes(gender.toLowerCase())) return res.status(400).json({ error: 'Choose a supported gender or leave it unspecified' });
  if (body.showMe != null && !['everyone', 'women', 'men', 'nonbinary'].includes(body.showMe)) return res.status(400).json({ error: 'Choose a valid audience preference' });
  if (body.active != null && typeof body.active !== 'boolean') return res.status(400).json({ error: 'Active must be true or false' });
  if (!cityInput) return res.status(400).json({ error: 'Add a suburb or city for the AI profile' });
  const location = await resolveLocation({ city: cityInput });
  if (location.error) return res.status(400).json({ error: location.error });
  const privateEmail = `agent-${crypto.randomBytes(18).toString('hex')}@managed.krave.invalid`;
  const neverUsedPassword = crypto.randomBytes(48).toString('base64url');
  const passwordHash = bcrypt.hashSync(neverUsedPassword, BCRYPT_ROUNDS);
  const result = await db.run(
    `INSERT INTO users (email, password_hash, name, age, gender, bio, interests, lat, lng, city, show_me, is_ai, ai_operator_notes, ai_reply_instructions, is_hidden_from_discover)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)` ,
    [privateEmail, passwordHash, name, age, gender, bio, JSON.stringify(interests), location.lat, location.lng, location.city, showMe, operatorNotes, replyInstructions, body.active === false ? 1 : 0]
  );
  const created = await db.get(
    'SELECT id, name, age, gender, show_me, bio, interests, city, avatar_url, ai_operator_notes, ai_reply_instructions, is_hidden_from_discover, created_at FROM users WHERE id = ?',
    [result.lastInsertRowid]
  );
  res.status(201).json(serializeAiAgent(created));
}));

app.patch('/api/admin/ai-agents/:id', adminAuth, writeLimiter, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid AI profile id' });
  const current = await db.get('SELECT * FROM users WHERE id = ? AND is_ai = 1', [id]);
  if (!current) return res.status(404).json({ error: 'AI profile not found' });
  const body = req.body || {};
  const name = body.name == null ? current.name : String(body.name).trim().slice(0, 60);
  const age = body.age == null ? Number(current.age) : Number(body.age);
  const gender = body.gender == null ? current.gender : String(body.gender).trim().slice(0, 30);
  const bio = body.bio == null ? current.bio : String(body.bio).trim().slice(0, 1000);
  const cityInput = body.city == null ? current.city : String(body.city).trim().slice(0, 80);
  const interests = body.interests == null ? parseAiAgentInterests(current.interests) : parseAiAgentInterests(body.interests);
  const operatorNotes = body.operatorNotes == null ? (current.ai_operator_notes || '') : String(body.operatorNotes).trim().slice(0, 5000);
  const replyInstructions = body.replyInstructions == null ? (current.ai_reply_instructions || '') : String(body.replyInstructions).trim().slice(0, 2000);
  const showMe = body.showMe == null ? (current.show_me || 'everyone') : (['everyone', 'women', 'men', 'nonbinary'].includes(body.showMe) ? body.showMe : 'everyone');
  if (!name) return res.status(400).json({ error: 'Add a display name for the AI profile' });
  if (!Number.isInteger(age) || age < 18 || age > 99) return res.status(400).json({ error: 'Age must be an integer from 18 to 99' });
  if (!['', 'female', 'male', 'non-binary'].includes(gender.toLowerCase())) return res.status(400).json({ error: 'Choose a supported gender or leave it unspecified' });
  if (body.showMe != null && !['everyone', 'women', 'men', 'nonbinary'].includes(body.showMe)) return res.status(400).json({ error: 'Choose a valid audience preference' });
  if (!cityInput) return res.status(400).json({ error: 'Add a suburb or city for the AI profile' });
  const cityChanged = body.city != null && cityInput !== String(current.city || '');
  const location = cityChanged ? await resolveLocation({ city: cityInput }) : { city: current.city, lat: current.lat, lng: current.lng };
  if (location.error) return res.status(400).json({ error: location.error });
  if (body.active != null && typeof body.active !== 'boolean') return res.status(400).json({ error: 'Active must be true or false' });
  const active = body.active == null ? Number(current.is_hidden_from_discover) !== 1 : body.active;
  await db.run(
    `UPDATE users SET name = ?, age = ?, gender = ?, bio = ?, interests = ?, city = ?, lat = ?, lng = ?, show_me = ?, ai_operator_notes = ?, ai_reply_instructions = ?, is_hidden_from_discover = ?
     WHERE id = ? AND is_ai = 1`,
    [name, age, gender, bio, JSON.stringify(interests), location.city, location.lat, location.lng, showMe, operatorNotes, replyInstructions, active ? 0 : 1, id]
  );
  const updated = await db.get(
    'SELECT id, name, age, gender, show_me, bio, interests, city, avatar_url, ai_operator_notes, ai_reply_instructions, is_hidden_from_discover, created_at FROM users WHERE id = ?',
    [id]
  );
  res.json(serializeAiAgent(updated));
}));

app.post('/api/admin/ai-agents/:id/photos', adminAuth, writeLimiter, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid AI profile id' });
  const agent = await db.get('SELECT id, avatar_url FROM users WHERE id = ? AND is_ai = 1', [id]);
  if (!agent) return res.status(404).json({ error: 'AI profile not found' });
  const { dataUrl } = req.body || {};
  const count = Number((await db.get('SELECT COUNT(*) AS c FROM photos WHERE user_id = ?', [id])).c);
  if (count >= MAX_PHOTOS) return res.status(400).json({ error: `This profile can have up to ${MAX_PHOTOS} photos` });
  try {
    const url = await storage.savePhoto(id, dataUrl);
    await db.run('INSERT INTO photos (user_id, url, position) VALUES (?, ?, ?)', [id, url, count]);
    if (!agent.avatar_url) await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [url, id]);
    const updated = await db.get('SELECT id, name, age, gender, show_me, bio, interests, city, avatar_url, ai_operator_notes, ai_reply_instructions, is_hidden_from_discover, created_at FROM users WHERE id = ?', [id]);
    res.status(201).json(serializeAiAgent(updated));
  } catch (error) {
    const status = error.statusCode === 400 || error.status === 413 ? (error.status || 400) : 503;
    res.status(status).json({ error: status < 500 ? error.message : 'Photo storage is temporarily unavailable' });
  }
}));

function parseAiImageTags(value) {
  const source = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(source.map((tag) => String(tag).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 20);
}

function serializeAiAgentImage(image) {
  let tags = [];
  try { tags = JSON.parse(image.tags || '[]'); } catch { tags = []; }
  return {
    id: Number(image.id),
    category: image.category,
    description: image.description || '',
    tags: Array.isArray(tags) ? tags : [],
    created_at: isoTime(image.created_at),
    url: `/api/admin/ai-agent-images/${Number(image.id)}/media`,
  };
}

app.get('/api/admin/ai-agents/:id/images', adminAuth, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid AI profile id' });
  if (!await db.get('SELECT id FROM users WHERE id = ? AND is_ai = 1', [id])) return res.status(404).json({ error: 'AI profile not found' });
  const images = await db.all('SELECT id, category, description, tags, created_at FROM ai_agent_images WHERE user_id = ? ORDER BY id DESC', [id]);
  res.setHeader('Cache-Control', 'no-store');
  res.json(images.map(serializeAiAgentImage));
}));

app.post('/api/admin/ai-agents/:id/images', adminAuth, writeLimiter, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid AI profile id' });
  if (!await db.get('SELECT id FROM users WHERE id = ? AND is_ai = 1', [id])) return res.status(404).json({ error: 'AI profile not found' });
  const category = req.body?.category;
  if (!['normal', 'explicit'].includes(category)) return res.status(400).json({ error: 'Choose normal or explicit for this image' });
  const description = String(req.body?.description || '').trim().slice(0, 240);
  const tags = parseAiImageTags(req.body?.tags);
  const dataUrl = req.body?.dataUrl;
  if (!dataUrl) return res.status(400).json({ error: 'Choose an image to upload' });
  const count = Number((await db.get('SELECT COUNT(*) AS c FROM ai_agent_images WHERE user_id = ?', [id])).c);
  if (count >= 100) return res.status(400).json({ error: 'This profile can have up to 100 shareable images' });
  let storageKey = null;
  try {
    if (!storage.privateMediaEnabled()) return res.status(503).json({ error: 'Private image storage is not configured yet' });
    storageKey = await storage.savePrivateMedia(id, dataUrl, 'private');
    const inserted = await db.run(
      'INSERT INTO ai_agent_images (user_id, storage_key, category, description, tags) VALUES (?, ?, ?, ?, ?)',
      [id, storageKey, category, description, JSON.stringify(tags)]
    );
    const saved = await db.get('SELECT id, category, description, tags, created_at FROM ai_agent_images WHERE id = ?', [inserted.lastInsertRowid]);
    res.status(201).json(serializeAiAgentImage(saved));
  } catch (error) {
    if (storageKey) await storage.deletePrivateMedia(storageKey).catch(() => {});
    const status = error.statusCode === 400 || error.status === 413 ? (error.status || 400) : 503;
    res.status(status).json({ error: status < 500 ? error.message : 'Image storage is temporarily unavailable' });
  }
}));

app.delete('/api/admin/ai-agents/:id/images/:imageId', adminAuth, writeLimiter, ah(async (req, res) => {
  const profileId = Number(req.params.id);
  const imageId = Number(req.params.imageId);
  if (!Number.isInteger(profileId) || profileId < 1 || !Number.isInteger(imageId) || imageId < 1) return res.status(400).json({ error: 'Choose a valid AI image' });
  const image = await db.get('SELECT id, storage_key FROM ai_agent_images WHERE id = ? AND user_id = ?', [imageId, profileId]);
  if (!image) return res.status(404).json({ error: 'AI image not found' });
  await storage.deletePrivateMedia(image.storage_key);
  await db.run('DELETE FROM ai_agent_images WHERE id = ? AND user_id = ?', [imageId, profileId]);
  res.json({ ok: true });
}));

app.get('/api/admin/ai-agent-images/:imageId/media', adminAuth, ah(async (req, res) => {
  const imageId = Number(req.params.imageId);
  if (!Number.isInteger(imageId) || imageId < 1) return res.sendStatus(404);
  const image = await db.get('SELECT storage_key FROM ai_agent_images WHERE id = ?', [imageId]);
  if (!image) return res.sendStatus(404);
  const media = await storage.getPrivateMedia(image.storage_key);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vary', 'Cookie, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Type', media.contentType);
  res.setHeader('Content-Disposition', 'inline');
  res.send(media.buffer);
}));

app.post('/api/admin/users/:id/remove-content', adminAuth, writeLimiter, ah(async (req, res) => {
  const userId = Number(req.params.id);
  const field = req.body?.field;
  if (!Number.isInteger(userId) || userId < 1 || userId === req.adminUser.id || !['name', 'bio'].includes(field)) {
    return res.status(400).json({ error: 'Choose a valid member and content field' });
  }
  const target = await db.get('SELECT id, email, is_admin FROM users WHERE id = ?', [userId]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (isAdminUser(target)) return res.status(403).json({ error: 'Moderator accounts cannot be changed from this panel' });
  const column = field === 'name' ? 'name' : 'bio';
  await db.run(`UPDATE users SET ${column} = ? WHERE id = ?`, ['[content removed]', userId]);
  res.json({ ok: true, id: userId, field, value: '[content removed]' });
}));

app.get('/api/admin/users/:id/photos', adminAuth, ah(async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ error: 'Invalid user id' });
  const user = await db.get('SELECT id, avatar_url FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const photos = await db.all('SELECT id, url, position FROM photos WHERE user_id = ? ORDER BY position, id', [userId]);
  const listed = photos.map((photo) => ({ ...photo, url: safeMediaUrl(photo.url), is_avatar: photo.url === user.avatar_url }));
  if (user.avatar_url && !photos.some((photo) => photo.url === user.avatar_url)) {
    listed.unshift({ id: 0, url: safeMediaUrl(user.avatar_url), position: -1, is_avatar: true, legacy_avatar: true });
  }
  res.json(listed);
}));

app.delete('/api/admin/users/:id/photos/:photoId', adminAuth, ah(async (req, res) => {
  const userId = Number(req.params.id);
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(userId) || userId < 1 || !Number.isInteger(photoId) || photoId < 0) {
    return res.status(400).json({ error: 'Invalid user or photo id' });
  }
  const user = await db.get('SELECT id, avatar_url FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (photoId === 0) {
    if (!user.avatar_url) return res.status(404).json({ error: 'Profile image not found' });
    await storage.deletePhoto(user.avatar_url);
    const next = await db.get('SELECT url FROM photos WHERE user_id = ? ORDER BY position, id LIMIT 1', [userId]);
    await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [next ? next.url : '', userId]);
    return res.json({ ok: true });
  }
  const photo = await db.get('SELECT id, url FROM photos WHERE id = ? AND user_id = ?', [photoId, userId]);
  if (!photo) return res.status(404).json({ error: 'Photo not found' });
  await storage.deletePhoto(photo.url);
  await db.run('DELETE FROM photos WHERE id = ? AND user_id = ?', [photoId, userId]);
  if (user.avatar_url === photo.url) {
    const next = await db.get('SELECT url FROM photos WHERE user_id = ? ORDER BY position, id LIMIT 1', [userId]);
    await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [next ? next.url : '', userId]);
  }
  res.json({ ok: true });
}));

app.post('/api/admin/users/:id/ban', adminAuth, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id === req.adminUser.id) return res.status(400).json({ error: 'Choose a valid non-admin user to suspend' });
  const target = await db.get('SELECT id, email, is_admin FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (isAdminUser(target)) return res.status(403).json({ error: 'Admin accounts cannot be suspended from this panel' });

  const { durationHours, reason } = req.body || {};
  const permanent = durationHours === 'permanent';
  const hours = Number(durationHours);
  if (!permanent && (!Number.isInteger(hours) || hours < 1 || hours > 24 * 365)) {
    return res.status(400).json({ error: 'Choose a suspension duration from 1 hour to 1 year, or permanent' });
  }
  const banUntil = permanent ? null : new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  const banReason = String(reason || '').trim().slice(0, 500) || 'Admin moderation action';
  await db.run(
    'UPDATE users SET is_banned = 1, ban_until = ?, ban_reason = ?, ban_set_by = ?, session_version = session_version + 1 WHERE id = ?',
    [banUntil, banReason, req.adminUser.id, id]
  );
  await disconnectLiveUser(id);
  io.in(`user:${id}`).disconnectSockets(true);
  res.json({ ok: true, is_banned: true, ban_until: banUntil, ban_reason: banReason });
}));

app.post('/api/admin/users/:id/unban', adminAuth, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid user id' });
  const result = await db.run(
    'UPDATE users SET is_banned = 0, ban_until = NULL, ban_reason = NULL, ban_set_by = NULL, session_version = session_version + 1 WHERE id = ?',
    [id]
  );
  if (!result.changes) return res.status(404).json({ error: 'User not found' });
  io.in(`user:${id}`).disconnectSockets(true);
  res.json({ ok: true });
}));

app.get('/api/notification-preferences', auth, ah(async (req, res) => {
  const prefs = await getNotificationPreferences(req.user.id);
  const user = await db.get('SELECT email_verified_at FROM users WHERE id = ?', [req.user.id]);
  const subscriptions = await db.get('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?', [req.user.id]);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    inApp: Number(prefs.in_app) === 1,
    push: Number(prefs.push) === 1,
    email: Number(prefs.email) === 1,
    pushAvailable: PUSH_ENABLED,
    pushSubscribed: Number(subscriptions.c) > 0,
    emailAvailable: Boolean(process.env.RESEND_API_KEY && user?.email_verified_at),
  });
}));

app.put('/api/notification-preferences', auth, writeLimiter, ah(async (req, res) => {
  const { inApp, email } = req.body || {};
  if (typeof inApp !== 'boolean' || typeof email !== 'boolean') {
    return res.status(400).json({ error: 'Choose whether in-app and email notifications are enabled' });
  }
  if (email) {
    const user = await db.get('SELECT email_verified_at FROM users WHERE id = ?', [req.user.id]);
    if (!process.env.RESEND_API_KEY || !user?.email_verified_at) {
      return res.status(400).json({ error: 'Email notifications require a verified email address and configured mail delivery' });
    }
  }
  await getNotificationPreferences(req.user.id);
  await db.run("UPDATE notification_preferences SET in_app = ?, email = ?, updated_at = datetime('now') WHERE user_id = ?", [inApp ? 1 : 0, email ? 1 : 0, req.user.id]);
  const prefs = await getNotificationPreferences(req.user.id);
  res.json({ inApp: Number(prefs.in_app) === 1, email: Number(prefs.email) === 1 });
}));

app.get('/api/push/config', auth, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ enabled: PUSH_ENABLED, publicKey: PUSH_ENABLED ? VAPID_PUBLIC_KEY : '' });
});

app.get('/api/push/status', auth, ah(async (req, res) => {
  const row = await db.get('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?', [req.user.id]);
  res.json({ enabled: PUSH_ENABLED, subscribed: Number(row.c) > 0 });
}));

app.post('/api/push/subscribe', auth, writeLimiter, ah(async (req, res) => {
  if (!PUSH_ENABLED) return res.status(503).json({ error: 'Browser push is not configured yet' });
  const subscription = req.body || {};
  const endpoint = typeof subscription.endpoint === 'string' ? subscription.endpoint : '';
  const p256dh = subscription.keys?.p256dh;
  const authKey = subscription.keys?.auth;
  let parsed;
  try { parsed = new URL(endpoint); } catch { return res.status(400).json({ error: 'Invalid push subscription' }); }
  const host = parsed.hostname.toLowerCase();
  const allowedHost = host === 'fcm.googleapis.com'
    || host === 'updates.push.services.mozilla.com'
    || host === 'web.push.apple.com'
    || host === 'notify.windows.com'
    || host.endsWith('.notify.windows.com');
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !allowedHost || typeof p256dh !== 'string' || typeof authKey !== 'string' || endpoint.length > 2048 || p256dh.length > 256 || authKey.length > 256) {
    return res.status(400).json({ error: 'Invalid push subscription' });
  }
  await db.run(
    `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
    [endpoint, req.user.id, p256dh, authKey]
  );
  await getNotificationPreferences(req.user.id);
  await db.run("UPDATE notification_preferences SET push = 1, updated_at = datetime('now') WHERE user_id = ?", [req.user.id]);
  res.json({ ok: true });
}));

app.delete('/api/push/subscribe', auth, writeLimiter, ah(async (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
  if (!endpoint) return res.status(400).json({ error: 'Push endpoint is required' });
  await db.run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [endpoint, req.user.id]);
  const remaining = await db.get('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?', [req.user.id]);
  await getNotificationPreferences(req.user.id);
  await db.run("UPDATE notification_preferences SET push = ?, updated_at = datetime('now') WHERE user_id = ?", [Number(remaining.c) > 0 ? 1 : 0, req.user.id]);
  res.json({ ok: true });
}));

app.get('/api/runtime-config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  // Preview proxies may remove Authorization/cookies. URL-token auth is allowed
  // only outside production and is enabled in the frontend from this flag.
  res.json({ previewAuthFallback: !IS_PROD, demoEnabled: DEMO_AUTH_ENABLED, maxPhotos: MAX_PHOTOS, privateMediaEnabled: storage.privateMediaEnabled(), googleClientId: GOOGLE_AUTH_ENABLED ? GOOGLE_CLIENT_ID : '', liveEnabled: LIVEKIT_ENABLED });
});

app.get('/api/live/sessions', auth, ah(async (req, res) => {
  if (!LIVEKIT_ENABLED) return res.json({ enabled: false, sessions: [] });
  let liveRooms = [];
  try { liveRooms = await reconcileLiveSessions(); }
  catch (error) { console.warn('[live] Could not refresh room state:', error.message); }
  const roomByName = new Map(liveRooms.map((room) => [room.name, room]));
  const rows = await db.all(
    `SELECT s.id, s.host_id, s.room_name, s.title, s.started_at, u.name AS host_name
     FROM live_sessions s JOIN users u ON u.id = s.host_id
     WHERE s.status = 'live' AND s.host_id <> ? AND u.is_hidden_from_discover = 0 AND u.is_banned = 0
       AND NOT EXISTS (
         SELECT 1 FROM blocks b
         WHERE (b.blocker_id = ? AND b.blocked_id = s.host_id)
            OR (b.blocker_id = s.host_id AND b.blocked_id = ?)
       )
     ORDER BY s.started_at DESC LIMIT 50`,
    [req.user.id, req.user.id, req.user.id]
  );
  res.json({ enabled: true, sessions: rows.map((row) => ({
    id: row.id,
    hostId: row.host_id,
    hostName: row.host_name,
    title: row.title,
    startedAt: isoTime(row.started_at),
    viewerCount: Math.max(0, Number(roomByName.get(row.room_name)?.numParticipants || 1) - 1),
  })) });
}));

app.post('/api/live/start', auth, liveStartLimiter, ah(async (req, res) => {
  if (!LIVEKIT_ENABLED) return res.status(503).json({ error: 'Live streaming is not configured yet' });
  const title = String(req.body?.title || '').trim();
  if (req.body?.consent !== true) return res.status(400).json({ error: 'Confirm the live broadcast safety notice before going live' });
  if (title.length > 80) return res.status(400).json({ error: 'Live title must be 80 characters or fewer' });
  const existing = await db.get("SELECT id FROM live_sessions WHERE host_id = ? AND status = 'live'", [req.user.id]);
  if (existing) return res.status(409).json({ error: 'You already have a live session. End it before starting another.' });
  const host = await db.get('SELECT id, name FROM users WHERE id = ?', [req.user.id]);
  if (!host) return res.status(404).json({ error: 'Account not found' });
  const id = crypto.randomUUID();
  const roomName = `krave-live-${id}`;
  try {
    await livekitRoomService.createRoom({
      name: roomName,
      emptyTimeout: 90,
      departureTimeout: 45,
      maxParticipants: 100,
      metadata: JSON.stringify({ kind: 'krave-host-broadcast', sessionId: id }),
    });
    await db.run('INSERT INTO live_sessions (id, host_id, room_name, title) VALUES (?, ?, ?, ?)', [id, host.id, roomName, title]);
    const session = { id, room_name: roomName };
    const token = await liveTokenFor(session, host, true);
    res.status(201).json({ id, title, hostId: host.id, hostName: host.name, startedAt: new Date().toISOString(), livekitUrl: LIVEKIT_URL, token, role: 'host' });
  } catch (error) {
    await db.run("UPDATE live_sessions SET status = 'ended', ended_at = datetime('now') WHERE id = ? AND status = 'live'", [id]).catch(() => {});
    await livekitRoomService.deleteRoom(roomName).catch(() => {});
    throw error;
  }
}));

app.post('/api/live/:id/join', auth, writeLimiter, ah(async (req, res) => {
  if (!LIVEKIT_ENABLED) return res.status(503).json({ error: 'Live streaming is not configured yet' });
  const id = String(req.params.id || '');
  const session = await db.get(
    `SELECT s.id, s.host_id, s.room_name, s.title, s.started_at, u.name AS host_name, u.is_hidden_from_discover
     FROM live_sessions s JOIN users u ON u.id = s.host_id
     WHERE s.id = ? AND s.status = 'live' AND u.is_banned = 0`,
    [id]
  );
  if (!session || (Number(session.host_id) !== Number(req.user.id) && Number(session.is_hidden_from_discover))) {
    return res.status(404).json({ error: 'This live session is no longer available' });
  }
  if (Number(session.host_id) !== Number(req.user.id)) {
    const blocked = await db.get('SELECT id FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', [req.user.id, session.host_id, session.host_id, req.user.id]);
    if (blocked) return res.status(404).json({ error: 'This live session is no longer available' });
  }
  const isHost = Number(session.host_id) === Number(req.user.id);
  const token = await liveTokenFor(session, { id: req.user.id, name: isHost ? session.host_name : 'KRAVE viewer' }, isHost);
  res.json({ id: session.id, title: session.title, hostId: session.host_id, hostName: session.host_name, startedAt: isoTime(session.started_at), livekitUrl: LIVEKIT_URL, token, role: isHost ? 'host' : 'viewer' });
}));

app.post('/api/live/:id/end', auth, writeLimiter, ah(async (req, res) => {
  const id = String(req.params.id || '');
  const session = await db.get("SELECT id, host_id FROM live_sessions WHERE id = ? AND status = 'live'", [id]);
  if (!session) return res.status(404).json({ error: 'Live session not found' });
  if (Number(session.host_id) !== Number(req.user.id)) return res.status(403).json({ error: 'Only the host can end this live session' });
  await terminateLiveSession(id);
  res.json({ ok: true });
}));

app.post('/api/live/:id/report', auth, reportLimiter, writeLimiter, ah(async (req, res) => {
  const id = String(req.params.id || '');
  const { reason, details } = req.body || {};
  if (!['nudity', 'harassment', 'underage', 'dangerous', 'other'].includes(reason)) return res.status(400).json({ error: 'Choose a report reason' });
  const session = await db.get('SELECT id, host_id, title FROM live_sessions WHERE id = ?', [id]);
  if (!session || Number(session.host_id) === Number(req.user.id)) return res.status(404).json({ error: 'Live session not found' });
  const duplicate = await db.get("SELECT id FROM reports WHERE reporter_id = ? AND reported_id = ? AND created_at > datetime('now', '-24 hours')", [req.user.id, session.host_id]);
  if (duplicate) return res.json({ ok: true, duplicate: true });
  const reportDetails = `Live session ${id}${session.title ? ` (“${session.title}”)` : ''}. ${String(details || '').trim()}`.slice(0, 1000);
  await db.run('INSERT INTO reports (reporter_id, reported_id, reason, details) VALUES (?, ?, ?, ?)', [req.user.id, session.host_id, `Live stream: ${reason}`, reportDetails]);
  void notifyAdminsOfReport().catch((error) => console.warn('[notify] Could not alert admins about live report:', error.message));
  res.json({ ok: true });
}));

app.get('/api/admin/live', adminAuth, ah(async (req, res) => {
  try { await reconcileLiveSessions(); }
  catch (error) { console.warn('[live] Could not refresh admin room state:', error.message); }
  const rows = await db.all(
    `SELECT s.id, s.title, s.started_at, u.id AS host_id, u.name AS host_name, u.email AS host_email
     FROM live_sessions s JOIN users u ON u.id = s.host_id WHERE s.status = 'live' ORDER BY s.started_at DESC`
  );
  res.json(rows.map((row) => ({ ...row, started_at: isoTime(row.started_at) })));
}));

app.post('/api/admin/live/:id/end', adminAuth, ah(async (req, res) => {
  const ended = await terminateLiveSession(String(req.params.id || ''));
  if (!ended) return res.status(404).json({ error: 'Live session not found or already ended' });
  res.json({ ok: true });
}));

app.get('/api/health', ah(async (req, res) => {
  let dbOk = true;
  try { await db.get('SELECT 1 AS ok'); } catch { dbOk = false; }
  res.status(dbOk ? 200 : 503).json({ ok: dbOk, app: 'KRAVE', engine: db.engine, storage: storage.driver, time: new Date().toISOString() });
}));

// ---------- profile ----------
app.get('/api/me', auth, ah(async (req, res) => {
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });
  const incoming = await db.get(
    `SELECT COUNT(*) AS c FROM likes l
     WHERE l.to_user = ? AND l.type = 'like'
       AND NOT EXISTS (
         SELECT 1 FROM likes own
         WHERE own.from_user = ? AND own.to_user = l.from_user AND own.type = 'like'
       )
       AND NOT EXISTS (
         SELECT 1 FROM blocks b
         WHERE (b.blocker_id = ? AND b.blocked_id = l.from_user)
            OR (b.blocker_id = l.from_user AND b.blocked_id = ?)
       )`,
    [me.id, me.id, me.id, me.id]
  );
  const swipes = await swipeQuota(me.id);
  const unmatchedMessages = await unmatchedMessageQuota(me.id);
  res.json({
    ...(await publicUser(me, { self: true })),
    is_admin: isAdminUser(me),
    email: me.email,
    lat: me.lat,
    lng: me.lng,
    incoming_likes: Number(incoming.c),
    swipe_limit: swipes.limit,
    swipes_used: swipes.used,
    swipes_remaining: swipes.remaining,
    swipes_reset_at: swipes.resetAt,
    unmatched_messages_remaining: unmatchedMessages.remaining,
    unmatched_messages_reset_at: unmatchedMessages.resetAt,
  });
}));

app.put('/api/me', auth, writeLimiter, ah(async (req, res) => {
  const { name, age, gender, bio, interests, lat, lng, city, show_me, is_hidden_from_discover } = req.body || {};
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });

  if (age != null && age !== '') {
    const a = Number(age);
    if (!Number.isInteger(a) || a < 18 || a > 99) return res.status(400).json({ error: 'Age must be an integer between 18 and 99' });
  }
  if ((lat != null && lat !== '' && !Number.isFinite(Number(lat))) || (lng != null && lng !== '' && !Number.isFinite(Number(lng)))) {
    return res.status(400).json({ error: 'Invalid coordinates' });
  }
  let nextCity = city != null ? String(city).trim().slice(0, 80) : me.city;
  let nextLat = lat != null && lat !== '' ? Number(lat) : me.lat;
  let nextLng = lng != null && lng !== '' ? Number(lng) : me.lng;
  if (!nextCity) return res.status(400).json({ error: 'Add your suburb so we can show you people nearby' });
  const cityChanged = city != null && nextCity !== String(me.city || '').trim();
  const coordsChanged =
    (lat != null && lat !== '' && Number(lat) !== Number(me.lat)) ||
    (lng != null && lng !== '' && Number(lng) !== Number(me.lng));
  // Typed a new location without using GPS? Resolve it so distance search still works.
  if (cityChanged && !coordsChanged) {
    const loc = await resolveLocation({ city: nextCity });
    if (loc.error) return res.status(400).json({ error: loc.error });
    nextLat = loc.lat;
    nextLng = loc.lng;
    nextCity = loc.city;
  }

  await db.run(
    `UPDATE users SET name = ?, age = ?, gender = ?, bio = ?, interests = ?, lat = ?, lng = ?, city = ?, avatar_url = ?, show_me = ?, is_hidden_from_discover = ?
     WHERE id = ?`,
    [
      name ?? me.name,
      age != null && age !== '' ? Number(age) : me.age,
      gender ?? me.gender,
      bio ?? me.bio,
      JSON.stringify(Array.isArray(interests) ? interests : JSON.parse(me.interests || '[]')),
      nextLat,
      nextLng,
      nextCity,
      safeMediaUrl(me.avatar_url),
      show_me && ['everyone', 'women', 'men', 'nonbinary'].includes(show_me) ? show_me : (me.show_me || 'everyone'),
      is_hidden_from_discover === true ? 1 : is_hidden_from_discover === false ? 0 : (me.is_hidden_from_discover ? 1 : 0),
      me.id,
    ]
  );
  const updated = await db.get('SELECT * FROM users WHERE id = ?', [me.id]);
  res.json(await publicUser(updated, { self: true }));
}));

app.get('/api/users/:id', auth, ah(async (req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ error: 'User not found' });
  const u = await db.get('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) return res.status(404).json({ error: 'User not found' });
  const self = id === req.user.id;
  // Profiles are only directly addressable by their owner or an existing match.
  if (!self && !(await isMatch(req.user.id, id))) return res.status(404).json({ error: 'User not found' });
  const blocked = await blockedIds(req.user.id);
  if (blocked.has(id)) return res.status(404).json({ error: 'User not found' });
  res.json(await publicUser(u, { self, isMatch: !self, viewerId: req.user.id }));
}));

// ---------- location lookup (free-text city + GPS) ----------
app.get('/api/geocode', auth, geocodeLimiter, ah(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2 || q.length > 120) return res.status(400).json({ error: 'Enter a town or suburb to look up' });
  try {
    const place = await searchPlace(q);
    if (!place) return res.status(404).json({ error: 'Location not found — try a nearby suburb' });
    res.json(place);
  } catch (e) {
    console.error('[geocode]', e.message);
    res.status(502).json({ error: 'Location lookup is unavailable right now' });
  }
}));

app.get('/api/geocode/reverse', auth, geocodeLimiter, ah(async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: 'Invalid coordinates' });
  }
  try {
    const place = await reversePlace(lat, lng);
    if (!place) return res.status(404).json({ error: 'Could not find your suburb' });
    res.json(place);
  } catch (e) {
    console.error('[geocode]', e.message);
    res.status(502).json({ error: 'Location lookup is unavailable right now' });
  }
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
    (u) => !u.is_hidden_from_discover && genderOk(u) && !swiped.has(u.id) && !blocked.has(u.id) && (u.age == null || (u.age >= minAge && u.age <= maxAge))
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
  res.json(result.filter((u) => u.distance_km == null || u.distance_km <= maxDistance).slice(0, 100));
}));

// ---------- nearby browse ----------
app.get('/api/nearby', auth, ah(async (req, res) => {
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });
  if (me.lat == null || me.lng == null) return res.json([]);
  const requestedDistance = Number.parseFloat(req.query.distance);
  const maxDistance = Number.isFinite(requestedDistance) ? Math.min(500, Math.max(1, requestedDistance)) : 50;
  const minAge = Number.parseInt(req.query.minAge, 10) || 18;
  const maxAge = Number.parseInt(req.query.maxAge, 10) || 99;
  const blocked = await blockedIds(me.id);
  const actions = new Map((await db.all('SELECT to_user, type FROM likes WHERE from_user = ?', [me.id])).map((r) => [r.to_user, r.type]));
  const matchedIds = new Set(await matchIdsOf(me.id));
  const users = await db.all('SELECT * FROM users WHERE id != ?', [me.id]);
  const nearby = [];
  for (const user of users) {
    if (user.is_hidden_from_discover || blocked.has(user.id)) continue;
    if (!showMeAllows(me.show_me, user.gender) || !showMeAllows(user.show_me, me.gender)) continue;
    if (user.age != null && (user.age < minAge || user.age > maxAge)) continue;
    if (user.lat == null || user.lng == null) continue;
    const distance = Math.round(haversineKm(me.lat, me.lng, user.lat, user.lng) * 10) / 10;
    if (distance > maxDistance) continue;
    const isMatched = matchedIds.has(user.id);
    nearby.push({ ...(await publicUser(user, { isMatch: isMatched, viewerId: me.id })), distance_km: distance, my_action: actions.get(user.id) || null, is_match: isMatched });
  }
  nearby.sort((a, b) => a.distance_km - b.distance_km || a.name.localeCompare(b.name));
  res.json(nearby.slice(0, 100));
}));

const UNMATCHED_MESSAGE_LIMIT = 3;
const unmatchedSendTails = new Map();

async function isAdminAccount(userId) {
  const user = await db.get('SELECT id, email, is_admin FROM users WHERE id = ?', [userId]);
  return isAdminUser(user);
}

async function unmatchedMessageQuota(userId) {
  if (await isAdminAccount(userId)) return { limit: null, used: 0, remaining: null, resetAt: null, unlimited: true };
  const row = await db.get(
    "SELECT COUNT(*) AS c, MIN(created_at) AS oldest FROM messages WHERE sender_id = ? AND is_unmatched = 1 AND created_at > datetime('now', '-24 hours')",
    [userId]
  );
  const used = Number(row?.c) || 0;
  const oldest = row?.oldest ? new Date(isoTime(row.oldest)).getTime() : NaN;
  const resetAt = used >= UNMATCHED_MESSAGE_LIMIT && Number.isFinite(oldest)
    ? new Date(oldest + 24 * 60 * 60 * 1000).toISOString()
    : null;
  return { limit: UNMATCHED_MESSAGE_LIMIT, used, remaining: Math.max(0, UNMATCHED_MESSAGE_LIMIT - used), resetAt };
}

async function withUnmatchedSendLock(userId, action) {
  const previous = unmatchedSendTails.get(userId) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  unmatchedSendTails.set(userId, tail);
  await previous;
  try { return await action(); }
  finally {
    release();
    if (unmatchedSendTails.get(userId) === tail) unmatchedSendTails.delete(userId);
  }
}

function publicMessage(message) {
  if (!message) return null;
  const { image_key: imageKey, ...publicFields } = message;
  return { ...publicFields, image_url: imageKey ? `/api/message-images/${message.id}` : null };
}

async function checkConversationSend(senderId, receiverId) {
  if (!Number.isInteger(receiverId) || receiverId < 1) return { status: 404, error: 'Profile not available' };
  const target = await db.get('SELECT * FROM users WHERE id = ?', [receiverId]);
  if (!target) return { status: 404, error: 'Profile not available' };
  if (senderId === receiverId) return { status: 400, error: 'You cannot message yourself' };
  if ((await blockedIds(senderId)).has(receiverId)) return { status: 403, error: 'You cannot message this person' };
  const matched = await isMatch(senderId, receiverId);
  const priorMessage = await db.get(
    'SELECT id FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) LIMIT 1',
    [senderId, receiverId, receiverId, senderId]
  );
  if (target.is_hidden_from_discover && !matched && !priorMessage) return { status: 404, error: 'Profile not available' };
  const quota = await unmatchedMessageQuota(senderId);
  if (!matched && !quota.unlimited && quota.remaining <= 0) {
    return { status: 429, code: 'UNMATCHED_MESSAGE_LIMIT', error: 'Your 3 free messages for the last 24 hours are used. Match with this person to keep chatting.', quota };
  }
  return { target, matched, quota };
}

async function sendConversationMessage(senderId, receiverId, text, imageKey = null) {
  if ((!String(text || '').trim() && !imageKey) || (imageKey && !String(imageKey).startsWith('message-images/'))) return { status: 400, error: 'Message needs text or an image' };
  return withUnmatchedSendLock(senderId, async () => {
    const check = await checkConversationSend(senderId, receiverId);
    if (check.status) return check;
    const { matched, quota } = check;
    const isUnmatched = matched || check.quota.unlimited ? 0 : 1;
    const info = await db.run(
      'INSERT INTO messages (sender_id, receiver_id, text, is_unmatched, image_key) VALUES (?, ?, ?, ?, ?)',
      [senderId, receiverId, String(text || '').trim(), isUnmatched, imageKey]
    );
    const message = await db.get('SELECT * FROM messages WHERE id = ?', [info.lastInsertRowid]);
    return { message, matched, quota: await unmatchedMessageQuota(senderId) };
  });
}

const aiReplyTails = new Map();

async function createAiReplyForLatest(aiUserId, memberId) {
  const aiProfile = await db.get('SELECT id, name, age, gender, city, bio, interests, ai_reply_instructions, is_ai, is_hidden_from_discover FROM users WHERE id = ?', [aiUserId]);
  if (!aiProfile || !aiProfile.is_ai || aiProfile.is_hidden_from_discover) return null;
  if ((await blockedIds(memberId)).has(aiUserId)) return null;
  const aiSettings = await readAiSettings();
  if (!getAiReplyConfig(aiSettings)) {
    const detail = !aiSettings.enabled
      ? 'AI replies are disabled in moderation settings.'
      : !String(aiSettings.baseUrl || '').trim()
        ? 'Provider URL is not set in moderation settings.'
        : !String(aiSettings.model || '').trim()
          ? 'Model name is not set in moderation settings.'
          : 'AI provider settings are invalid; check the URL and provider type.';
    setAiReplyStatus('not_configured', detail, aiUserId);
    return null;
  }

  const historyQuery = `SELECT * FROM (
       SELECT id, sender_id, receiver_id, text, created_at
       FROM messages
       WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
       ORDER BY id DESC LIMIT 24
     ) recent ORDER BY id ASC`;
  const historyParams = [aiUserId, memberId, memberId, aiUserId];
  const initialHistory = await db.all(historyQuery, historyParams);
  const initialLatest = initialHistory[initialHistory.length - 1];
  if (!initialLatest || Number(initialLatest.sender_id) !== Number(memberId) || !String(initialLatest.text || '').trim()) return null;

  const replyDelayMs = getAiReplyDelayMs(initialHistory, aiUserId, Math.random, aiSettings);
  if (replyDelayMs > 0) setAiReplyStatus('waiting', `Waiting ${Math.ceil(replyDelayMs / 1000)} seconds before sending the request.`, aiUserId);
  else setAiReplyStatus('requesting', 'Sending request to the configured provider.', aiUserId);
  await waitForAiReply(replyDelayMs);

  const currentProfileBeforeReply = await db.get('SELECT is_ai, is_hidden_from_discover FROM users WHERE id = ?', [aiUserId]);
  if (!currentProfileBeforeReply?.is_ai || currentProfileBeforeReply.is_hidden_from_discover || (await blockedIds(memberId)).has(aiUserId)) return null;
  const history = await db.all(historyQuery, historyParams);
  const latest = history[history.length - 1];
  if (!latest || Number(latest.sender_id) !== Number(memberId) || !String(latest.text || '').trim()) return null;

  setAiReplyStatus('requesting', 'Waiting for a response from the configured provider.', aiUserId);
  const replyText = await generateReply(aiProfile, history, aiSettings);
  if (!replyText) {
    setAiReplyStatus('empty_response', 'The provider returned an empty reply.', aiUserId);
    return null;
  }

  // Do not post a stale model response if the member has sent another message
  // while the provider was generating; the queued follow-up will use the newer context.
  const latestNow = await db.get(
    'SELECT id, sender_id FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) ORDER BY id DESC LIMIT 1',
    [aiUserId, memberId, memberId, aiUserId]
  );
  const currentProfile = await db.get('SELECT is_ai, is_hidden_from_discover FROM users WHERE id = ?', [aiUserId]);
  if (Number(latestNow?.id) !== Number(latest.id) || !currentProfile?.is_ai || currentProfile.is_hidden_from_discover || (await blockedIds(memberId)).has(aiUserId)) return null;

  let imageKey = null;
  try {
    const recipient = await db.get('SELECT age, age_confirmed_at FROM users WHERE id = ?', [memberId]);
    const availableImages = await db.all(
      'SELECT id, category, description, tags, storage_key FROM ai_agent_images WHERE user_id = ? ORDER BY id',
      [aiUserId]
    );
    const selectedImage = chooseImageForRequest(latest.text, availableImages, {
      adultEligible: Number(recipient?.age) >= 18 && Boolean(recipient?.age_confirmed_at),
    });
    if (selectedImage) imageKey = await storage.copyPrivateMedia(aiUserId, selectedImage.storage_key, 'message-images');
  } catch (error) {
    console.warn('[ai-image] Could not attach a managed-profile image:', String(error?.message || 'storage error').slice(0, 250));
  }

  let info;
  try {
    info = await db.run(
      'INSERT INTO messages (sender_id, receiver_id, text, is_unmatched, image_key) VALUES (?, ?, ?, 0, ?)',
      [aiUserId, memberId, replyText, imageKey]
    );
  } catch (error) {
    if (imageKey) await storage.deletePrivateMedia(imageKey).catch(() => {});
    throw error;
  }
  const stored = await db.get('SELECT * FROM messages WHERE id = ?', [info.lastInsertRowid]);
  const payload = { ...publicMessage(stored), created_at: isoTime(stored.created_at), conversationWith: aiUserId };
  io.to(`user:${memberId}`).emit('message:new', payload);
  setAiReplyStatus('replied', 'Reply generated and delivered.', aiUserId);
  return payload;
}

function queueAiReply(aiUserId, memberId) {
  const key = `${aiUserId}:${memberId}`;
  const previous = aiReplyTails.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => createAiReplyForLatest(aiUserId, memberId)).catch((error) => {
    const message = String(error?.message || '');
    const detail = /^AI provider returned HTTP \d+/.test(message)
      ? message.slice(0, 450)
      : error?.name === 'AbortError'
        ? 'Provider request timed out.'
        : `Provider request failed${error?.cause?.code ? ` (${error.cause.code})` : ''}.`;
    setAiReplyStatus('provider_error', detail, aiUserId);
    console.warn('[ai-reply] Could not generate a reply:', detail);
    return null;
  });
  aiReplyTails.set(key, next);
  void next.finally(() => { if (aiReplyTails.get(key) === next) aiReplyTails.delete(key); });
  return next;
}

async function swipeQuota(userId) {
  if (await isAdminAccount(userId)) return { limit: null, used: 0, remaining: null, resetAt: null, unlimited: true };
  const row = await db.get(
    "SELECT COUNT(*) AS c, MIN(created_at) AS oldest FROM likes WHERE from_user = ? AND created_at > datetime('now', '-24 hours')",
    [userId]
  );
  const used = Number(row && row.c) || 0;
  let resetAt = null;
  if (used > 0 && row.oldest) {
    let raw;
    if (row.oldest instanceof Date) {
      raw = row.oldest;
    } else {
      let s = String(row.oldest);
      if (!/[zZ]$/.test(s) && !/[+-]\d{2}:?\d{2}$/.test(s)) s = s.replace(' ', 'T') + 'Z';
      raw = new Date(s);
    }
    if (!Number.isNaN(raw.getTime())) resetAt = new Date(raw.getTime() + 24 * 60 * 60 * 1000).toISOString();
  }
  return { limit: SWIPE_LIMIT, used, remaining: Math.max(0, SWIPE_LIMIT - used), resetAt };
}

function formatSwipeReset(resetAt) {
  if (!resetAt) return 'later today';
  const ms = new Date(resetAt).getTime() - Date.now();
  if (ms <= 0) return 'now';
  const mins = Math.ceil(ms / 60000);
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
}

app.post('/api/swipe', auth, writeLimiter, ah(async (req, res) => {
  const { userId, type } = req.body || {};
  if (!['like', 'pass'].includes(type)) return res.status(400).json({ error: 'Invalid swipe type' });
  const target = await db.get('SELECT * FROM users WHERE id = ?', [parseInt(userId)]);
  if (!target || target.is_hidden_from_discover) return res.status(404).json({ error: 'Profile not available' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'You cannot swipe on yourself' });
  if ((await blockedIds(req.user.id)).has(target.id)) return res.status(403).json({ error: 'You have blocked this user' });

  // Changing an earlier swipe shouldn't cost another swipe.
  const existing = await db.get('SELECT id FROM likes WHERE from_user = ? AND to_user = ?', [req.user.id, target.id]);
  if (!existing) {
    const quota = await swipeQuota(req.user.id);
    if (!quota.unlimited && quota.remaining <= 0) {
      return res.status(429).json({
        error: `You've used all ${quota.limit} swipes for today — resets in ${formatSwipeReset(quota.resetAt)}.`,
        code: 'SWIPE_LIMIT',
        ...quota,
      });
    }
  }

  await db.run('INSERT OR REPLACE INTO likes (from_user, to_user, type) VALUES (?, ?, ?)', [req.user.id, target.id, type]);

  let matched = false;
  if (type === 'like') {
    const back = await db.get(
      "SELECT * FROM likes WHERE from_user = ? AND to_user = ? AND type = 'like'",
      [target.id, req.user.id]
    );
    if (back) matched = true;
  }
  io.to(`user:${target.id}`).emit('likes:changed');
  if (existing && type === 'pass') io.to(`user:${target.id}`).emit('matches:changed');
  if (matched) {
    const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    io.to(`user:${target.id}`).emit('match:new', await publicUser(me, { isMatch: true, viewerId: target.id }));
    void deliverUserNotification(target.id, 'match', { type: 'match', title: 'It’s a match!', body: 'You have a new match on KRAVE.', url: '/?tab=matches' });
  }
  res.json({ matched, match: matched ? await publicUser(target, { isMatch: true, viewerId: req.user.id }) : null, swipes: await swipeQuota(req.user.id) });
}));

// ---------- public chat rooms ----------
const DEFAULT_CHAT_ROOM = 'Melbourne Lounge';

async function ensureDefaultChatRoom() {
  let room = await db.get('SELECT id, name, created_at FROM chat_rooms WHERE LOWER(name) = LOWER(?)', [DEFAULT_CHAT_ROOM]);
  if (room) return room;
  try {
    await db.run('INSERT INTO chat_rooms (name) VALUES (?)', [DEFAULT_CHAT_ROOM]);
  } catch (error) {
    // Another app instance may have created the default room at the same time.
    room = await db.get('SELECT id, name, created_at FROM chat_rooms WHERE LOWER(name) = LOWER(?)', [DEFAULT_CHAT_ROOM]);
    if (!room) throw error;
  }
  return db.get('SELECT id, name, created_at FROM chat_rooms WHERE LOWER(name) = LOWER(?)', [DEFAULT_CHAT_ROOM]);
}

app.get('/api/chat-rooms', auth, ah(async (req, res) => {
  await ensureDefaultChatRoom();
  const rooms = await db.all(
    `SELECT r.id, r.name, r.created_at, COALESCE(u.name, 'KRAVE') AS creator_name,
       (SELECT COUNT(*) FROM chat_room_messages m WHERE m.room_id = r.id) AS message_count
     FROM chat_rooms r LEFT JOIN users u ON u.id = r.created_by
     ORDER BY CASE WHEN LOWER(r.name) = LOWER(?) THEN 0 ELSE 1 END, LOWER(r.name)`,
    [DEFAULT_CHAT_ROOM]
  );
  res.json(rooms.map((room) => ({ ...room, created_at: isoTime(room.created_at), message_count: Number(room.message_count) || 0 })));
}));

app.post('/api/chat-rooms', auth, ah(async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 40) return res.status(400).json({ error: 'Room names must be between 2 and 40 characters.' });
  const created = await db.get('SELECT COUNT(*) AS count FROM chat_rooms WHERE created_by = ?', [req.user.id]);
  if (Number(created?.count) >= 10) return res.status(429).json({ error: 'You have reached the limit of 10 rooms you can create.' });
  const exists = await db.get('SELECT id FROM chat_rooms WHERE LOWER(name) = LOWER(?)', [name]);
  if (exists) return res.status(409).json({ error: 'A room with that name already exists.' });
  let result;
  try {
    result = await db.run('INSERT INTO chat_rooms (name, created_by) VALUES (?, ?)', [name, req.user.id]);
  } catch (error) {
    if (/unique|duplicate/i.test(error.message || '')) return res.status(409).json({ error: 'A room with that name already exists.' });
    throw error;
  }
  const room = await db.get('SELECT id, name, created_at FROM chat_rooms WHERE id = ?', [result.lastInsertRowid]);
  io.emit('chat-rooms:changed');
  res.status(201).json({ ...room, created_at: isoTime(room.created_at) });
}));

// ---------- matches ----------
app.get('/api/matches', auth, ah(async (req, res) => {
  const rows = await db.all(
    `WITH matched AS (
       SELECT to_user AS id FROM likes WHERE from_user = ? AND type = 'like'
       INTERSECT
       SELECT from_user AS id FROM likes WHERE to_user = ? AND type = 'like'
     )
     SELECT u.*, CASE WHEN u.id IN (SELECT id FROM matched) THEN 1 ELSE 0 END AS is_match
     FROM users u
     WHERE u.id IN (SELECT id FROM matched)
        OR EXISTS (
          SELECT 1 FROM messages m
          WHERE (m.sender_id = ? AND m.receiver_id = u.id)
             OR (m.receiver_id = ? AND m.sender_id = u.id)
        )`,
    [req.user.id, req.user.id, req.user.id, req.user.id]
  );

  const blocked = await blockedIds(req.user.id);
  const myActions = new Map((await db.all('SELECT to_user, type FROM likes WHERE from_user = ?', [req.user.id])).map((r) => [r.to_user, r.type]));
  const out = [];
  for (const u of rows) {
    if (blocked.has(u.id)) continue;
    const clear = await db.get('SELECT cleared_through_id FROM conversation_clears WHERE user_id = ? AND other_user_id = ?', [req.user.id, u.id]);
    const clearedThroughId = Number(clear?.cleared_through_id) || 0;
    const last = await db.get(
      `SELECT m.* FROM messages m
       WHERE ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?))
         AND m.id > ?
         AND NOT EXISTS (SELECT 1 FROM message_hides h WHERE h.message_id = m.id AND h.user_id = ?)
       ORDER BY m.id DESC LIMIT 1`,
      [req.user.id, u.id, u.id, req.user.id, clearedThroughId, req.user.id]
    );
    if ((clear && !last) || (!last && !Number(u.is_match))) continue;
    const unread = await db.get(
      `SELECT COUNT(*) AS c FROM messages m
       WHERE m.sender_id = ? AND m.receiver_id = ? AND m.read = 0 AND m.id > ?
         AND NOT EXISTS (SELECT 1 FROM message_hides h WHERE h.message_id = m.id AND h.user_id = ?)`,
      [u.id, req.user.id, clearedThroughId, req.user.id]
    );
    out.push({
      ...(await publicUser(u, { isMatch: Boolean(Number(u.is_match)), viewerId: req.user.id })),
      is_match: Boolean(Number(u.is_match)),
      my_action: myActions.get(u.id) || null,
      last_message: last
        ? { text: last.text || (last.image_key ? '📷 Image' : ''), created_at: isoTime(last.created_at), from_me: last.sender_id === req.user.id }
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
  if ((await blockedIds(req.user.id)).has(otherId)) return res.status(403).json({ error: 'You cannot access this conversation' });
  const matched = await isMatch(req.user.id, otherId);
  const priorMessage = await db.get(
    'SELECT id FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) LIMIT 1',
    [req.user.id, otherId, otherId, req.user.id]
  );
  if (other.is_hidden_from_discover && !matched && !priorMessage) return res.status(404).json({ error: 'Profile not available' });
  const clear = await db.get('SELECT cleared_through_id FROM conversation_clears WHERE user_id = ? AND other_user_id = ?', [req.user.id, otherId]);
  const clearedThroughId = Number(clear?.cleared_through_id) || 0;
  await db.run(
    `UPDATE messages SET read = 1
     WHERE sender_id = ? AND receiver_id = ? AND id > ?
       AND NOT EXISTS (SELECT 1 FROM message_hides h WHERE h.message_id = messages.id AND h.user_id = ?)`,
    [otherId, req.user.id, clearedThroughId, req.user.id]
  );
  const messages = await db.all(
    `SELECT m.* FROM messages m
     WHERE ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?))
       AND m.id > ?
       AND NOT EXISTS (SELECT 1 FROM message_hides h WHERE h.message_id = m.id AND h.user_id = ?)
     ORDER BY m.id ASC`,
    [req.user.id, otherId, otherId, req.user.id, clearedThroughId, req.user.id]
  );
  res.json({
    user: await publicUser(other, { isMatch: matched, viewerId: req.user.id }),
    is_match: matched,
    unmatched_messages: await unmatchedMessageQuota(req.user.id),
    messages: messages.map((m) => ({ ...publicMessage(m), created_at: isoTime(m.created_at) })),
  });
}));

app.delete('/api/conversations/:userId', auth, writeLimiter, ah(async (req, res) => {
  const otherId = Number.parseInt(req.params.userId, 10);
  if (!Number.isInteger(otherId) || otherId < 1 || otherId === Number(req.user.id)) return res.status(400).json({ error: 'Choose a valid conversation' });
  if (!await db.get('SELECT id FROM users WHERE id = ?', [otherId])) return res.status(404).json({ error: 'Conversation not found' });
  const latest = await db.get(
    'SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)',
    [req.user.id, otherId, otherId, req.user.id]
  );
  const clearedThroughId = Number(latest?.id) || 0;
  const matched = await isMatch(req.user.id, otherId);
  if (!matched && !clearedThroughId) return res.status(404).json({ error: 'Conversation not found' });
  await db.run(
    `INSERT INTO conversation_clears (user_id, other_user_id, cleared_through_id) VALUES (?, ?, ?)
     ON CONFLICT(user_id, other_user_id) DO UPDATE SET cleared_through_id = excluded.cleared_through_id`,
    [req.user.id, otherId, clearedThroughId]
  );
  io.to(`user:${req.user.id}`).emit('conversation:cleared', { otherUserId: otherId, clearedThroughId });
  res.json({ ok: true, clearedThroughId });
}));

app.delete('/api/messages/:userId/:messageId', auth, writeLimiter, ah(async (req, res) => {
  const otherId = Number.parseInt(req.params.userId, 10);
  const messageId = Number.parseInt(req.params.messageId, 10);
  if (!Number.isInteger(otherId) || otherId < 1 || !Number.isInteger(messageId) || messageId < 1 || otherId === Number(req.user.id)) {
    return res.status(400).json({ error: 'Choose a valid message' });
  }
  const message = await db.get(
    'SELECT id FROM messages WHERE id = ? AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))',
    [messageId, req.user.id, otherId, otherId, req.user.id]
  );
  if (!message) return res.status(404).json({ error: 'Message not found in this conversation' });
  await db.run(
    'INSERT INTO message_hides (user_id, message_id) VALUES (?, ?) ON CONFLICT(user_id, message_id) DO NOTHING',
    [req.user.id, messageId]
  );
  io.to(`user:${req.user.id}`).emit('message:deleted', { messageId, conversationWith: otherId });
  res.json({ ok: true });
}));

app.get('/api/message-images/:messageId', auth, ah(async (req, res) => {
  const messageId = Number(req.params.messageId);
  if (!Number.isInteger(messageId) || messageId < 1) return res.sendStatus(404);
  const message = await db.get('SELECT id, sender_id, receiver_id, image_key FROM messages WHERE id = ?', [messageId]);
  if (!message?.image_key) return res.sendStatus(404);
  const senderId = Number(message.sender_id);
  const receiverId = Number(message.receiver_id);
  if (Number(req.user.id) !== senderId && Number(req.user.id) !== receiverId) return res.sendStatus(404);
  if ((await blockedIds(req.user.id)).has(Number(req.user.id) === senderId ? receiverId : senderId)) return res.sendStatus(404);
  const otherId = Number(req.user.id) === senderId ? receiverId : senderId;
  const clear = await db.get('SELECT cleared_through_id FROM conversation_clears WHERE user_id = ? AND other_user_id = ?', [req.user.id, otherId]);
  if (Number(message.id) <= (Number(clear?.cleared_through_id) || 0)) return res.sendStatus(404);
  if (await db.get('SELECT message_id FROM message_hides WHERE user_id = ? AND message_id = ?', [req.user.id, messageId])) return res.sendStatus(404);
  const media = await storage.getPrivateMedia(message.image_key);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vary', 'Cookie, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Type', media.contentType);
  res.setHeader('Content-Disposition', 'inline');
  res.send(media.buffer);
}));

app.post('/api/messages/:userId', auth, messageLimiter, writeLimiter, ah(async (req, res) => {
  const otherId = parseInt(req.params.userId);
  const text = ((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: 'Message cannot be empty' });
  if (text.length > 2000) return res.status(400).json({ error: 'Message too long' });
  const result = await sendConversationMessage(req.user.id, otherId, text);
  if (result.status) return res.status(result.status).json({ error: result.error, code: result.code, unmatched_messages: result.quota });
  const payload = { ...publicMessage(result.message), created_at: isoTime(result.message.created_at) };
  io.to(`user:${otherId}`).emit('message:new', { ...payload, conversationWith: req.user.id });
  void deliverUserNotification(otherId, 'message', { type: 'message', title: 'New message', body: 'You have a new message on KRAVE.', url: '/?tab=matches' });
  // Keep the send request responsive; the AI reply is generated later and
  // delivered over the conversation socket when its randomized delay expires.
  void queueAiReply(otherId, req.user.id);
  res.json({ ...payload, is_match: result.matched, unmatched_messages: result.quota });
}));

app.post('/api/messages/:userId/image', auth, messageLimiter, writeLimiter, ah(async (req, res) => {
  if (!storage.privateMediaEnabled()) return res.status(503).json({ error: 'Private image storage is not configured yet' });
  const otherId = Number.parseInt(req.params.userId, 10);
  const caption = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const dataUrl = req.body?.dataUrl;
  if (!dataUrl) return res.status(400).json({ error: 'Choose an image to send' });
  if (caption.length > 2000) return res.status(400).json({ error: 'Message too long' });
  const access = await checkConversationSend(req.user.id, otherId);
  if (access.status) return res.status(access.status).json({ error: access.error, code: access.code, unmatched_messages: access.quota });
  let imageKey = null;
  try {
    imageKey = await storage.savePrivateMedia(req.user.id, dataUrl, 'message-images');
    const result = await sendConversationMessage(req.user.id, otherId, caption, imageKey);
    if (result.status) {
      await storage.deletePrivateMedia(imageKey);
      return res.status(result.status).json({ error: result.error, code: result.code, unmatched_messages: result.quota });
    }
    const payload = { ...publicMessage(result.message), created_at: isoTime(result.message.created_at) };
    io.to(`user:${otherId}`).emit('message:new', { ...payload, conversationWith: req.user.id });
    void deliverUserNotification(otherId, 'message', { type: 'message', title: 'New message', body: 'You have a new message on KRAVE.', url: '/?tab=matches' });
    if (caption) void queueAiReply(otherId, req.user.id);
    res.json({ ...payload, is_match: result.matched, unmatched_messages: result.quota });
  } catch (error) {
    if (imageKey) await storage.deletePrivateMedia(imageKey).catch(() => {});
    const status = error.statusCode === 400 || error.statusCode === 503 ? error.statusCode : 503;
    res.status(status).json({ error: status === 400 ? error.message : 'Image message could not be sent right now' });
  }
}));

// ---------- photo gallery ----------
const MAX_PHOTOS = parseInt(process.env.MAX_PHOTOS || '6', 10);

app.post('/api/me/photos', auth, writeLimiter, ah(async (req, res) => {
  const { dataUrl } = req.body || {};
  const count = Number((await db.get('SELECT COUNT(*) AS c FROM photos WHERE user_id = ?', [req.user.id])).c);
  if (count >= MAX_PHOTOS) return res.status(400).json({ error: `You can have up to ${MAX_PHOTOS} photos` });
  try {
    const url = await storage.savePhoto(req.user.id, dataUrl);
    await db.run('INSERT INTO photos (user_id, url, position) VALUES (?, ?, ?)', [req.user.id, url, count]);
    const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!me.avatar_url) await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [url, req.user.id]);
    res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]), { self: true }));
  } catch (e) {
    const status = e.statusCode === 400 || e.status === 413 ? (e.status || 400) : 503;
    res.status(status).json({ error: status < 500 ? e.message : 'Photo storage is temporarily unavailable' });
  }
}));

app.delete('/api/me/photos', auth, writeLimiter, ah(async (req, res) => {
  const { url } = req.body || {};
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  const row = await db.get('SELECT * FROM photos WHERE user_id = ? AND url = ?', [req.user.id, url]);
  if (!row && url !== me.avatar_url) return res.status(404).json({ error: 'Photo not found' });
  await storage.deletePhoto(url);
  await db.run('DELETE FROM photos WHERE user_id = ? AND url = ?', [req.user.id, url]);
  if (me.avatar_url === url) {
    const next = await db.get('SELECT url FROM photos WHERE user_id = ? ORDER BY position, id LIMIT 1', [req.user.id]);
    await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [next ? next.url : '', req.user.id]);
  }
  res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]), { self: true }));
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
  res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]), { self: true }));
}));

// legacy single-photo replace (kept for older clients)
app.post('/api/me/photo', auth, writeLimiter, ah(async (req, res) => {
  const { dataUrl } = req.body || {};
  try {
    const url = await storage.savePhoto(req.user.id, dataUrl);
    const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    await db.run('INSERT INTO photos (user_id, url, position) VALUES (?, ?, 0)', [req.user.id, url]);
    await db.run('UPDATE users SET avatar_url = ? WHERE id = ?', [url, req.user.id]);
    if (me.avatar_url && me.avatar_url !== url) await storage.deletePhoto(me.avatar_url);
    await db.run('DELETE FROM photos WHERE user_id = ? AND url != ?', [req.user.id, url]);
    res.json(await publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]), { self: true }));
  } catch (e) {
    const status = e.statusCode === 400 || e.status === 413 ? (e.status || 400) : 503;
    res.status(status).json({ error: status < 500 ? e.message : 'Photo storage is temporarily unavailable' });
  }
}));

app.get('/api/me/private-photos', auth, ah(async (req, res) => {
  const user = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ private_photos: (await publicUser(user, { self: true })).private_photos || [] });
}));

app.post('/api/me/private-photos', auth, writeLimiter, ah(async (req, res) => {
  if (!storage.privateMediaEnabled()) return res.status(503).json({ error: 'Private image storage is not configured yet' });
  const slots = new Set((await db.all('SELECT slot FROM private_photos WHERE user_id = ?', [req.user.id])).map((row) => Number(row.slot)));
  const slot = [0, 1].find((candidate) => !slots.has(candidate));
  if (slot === undefined) return res.status(400).json({ error: 'You can save up to 2 private photos' });
  const dataUrl = req.body?.dataUrl;
  let storageKey = null;
  try {
    storageKey = await storage.savePrivateMedia(req.user.id, dataUrl, 'private');
    await db.run('INSERT INTO private_photos (user_id, storage_key, slot) VALUES (?, ?, ?)', [req.user.id, storageKey, slot]);
    const user = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    res.json({ private_photos: (await publicUser(user, { self: true })).private_photos || [] });
  } catch (error) {
    if (storageKey) await storage.deletePrivateMedia(storageKey).catch(() => {});
    const slotConflict = error.code === '23505' || error.code === 'SQLITE_CONSTRAINT_UNIQUE';
    const status = slotConflict ? 409 : error.statusCode === 400 || error.statusCode === 503 ? error.statusCode : 503;
    res.status(status).json({ error: slotConflict ? 'You can save up to 2 private photos' : status === 400 ? error.message : 'Private photo storage is temporarily unavailable' });
  }
}));

app.delete('/api/me/private-photos/:photoId', auth, writeLimiter, ah(async (req, res) => {
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(photoId) || photoId < 1) return res.status(400).json({ error: 'Choose a valid private photo' });
  const photo = await db.get('SELECT id, storage_key FROM private_photos WHERE id = ? AND user_id = ?', [photoId, req.user.id]);
  if (!photo) return res.status(404).json({ error: 'Private photo not found' });
  await storage.deletePrivateMedia(photo.storage_key);
  await db.run('DELETE FROM private_photos WHERE id = ? AND user_id = ?', [photoId, req.user.id]);
  const user = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json({ private_photos: (await publicUser(user, { self: true })).private_photos || [] });
}));

app.get('/api/private-photos/:photoId', auth, ah(async (req, res) => {
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(photoId) || photoId < 1) return res.sendStatus(404);
  const photo = await db.get('SELECT id, user_id, storage_key FROM private_photos WHERE id = ?', [photoId]);
  if (!photo) return res.sendStatus(404);
  if (Number(photo.user_id) !== Number(req.user.id)) {
    if ((await blockedIds(req.user.id)).has(Number(photo.user_id))) return res.sendStatus(404);
    if (!(await isMatch(req.user.id, Number(photo.user_id)))) return res.sendStatus(404);
  }
  const media = await storage.getPrivateMedia(photo.storage_key);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vary', 'Cookie, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Type', media.contentType);
  res.setHeader('Content-Disposition', 'inline');
  res.send(media.buffer);
}));

// ---------- user search (lookup, not a directory dump) ----------
// GET /api/search?q=&minAge=&maxAge=&distance=&interests=a,b&sort=distance|active|new&online=1
app.get('/api/search', auth, ah(async (req, res) => {
  const me = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!me) return res.status(404).json({ error: 'User not found' });

  const q = (req.query.q || '').trim().toLowerCase();
  if (q.length < 2) return res.status(400).json({ error: 'Type at least 2 characters to search' });
  if (q.length > 120) return res.status(400).json({ error: 'Search term is too long' });

  const minAge = parseInt(req.query.minAge) || 18;
  const maxAge = parseInt(req.query.maxAge) || 99;
  const maxDistance = parseFloat(req.query.distance) || 100;
  const wanted = String(req.query.interests || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const sort = req.query.sort || 'distance';
  const onlineOnly = req.query.online === '1';
  const limit = Math.min(20, Math.max(1, parseInt(req.query.limit) || 20));

  // Apply the same visibility rules as discovery, in both directions.
  const blocked = await blockedIds(me.id);
  const matchedIds = new Set(await matchIdsOf(me.id));
  const myActions = new Map(
    (await db.all('SELECT to_user, type FROM likes WHERE from_user = ?', [me.id])).map((r) => [r.to_user, r.type])
  );
  const all = await db.all('SELECT * FROM users WHERE id != ?', [me.id]);

  const results = [];
  for (const u of all) {
    if (blocked.has(u.id) || u.is_hidden_from_discover) continue;
    if (!showMeAllows(me.show_me, u.gender)) continue;
    if (!showMeAllows(u.show_me, me.gender)) continue;
    if (u.age != null && (u.age < minAge || u.age > maxAge)) continue;

    let interests = [];
    try { interests = JSON.parse(u.interests || '[]'); } catch { interests = []; }
    const lower = interests.map((i) => String(i).toLowerCase());

    const distance =
      me.lat != null && u.lat != null ? Math.round(haversineKm(me.lat, me.lng, u.lat, u.lng) * 10) / 10 : null;
    if (distance != null && distance > maxDistance) continue;

    // text query matches name, bio, city, or interests
    const hay = [u.name, u.bio, u.city, ...interests].join(' ').toLowerCase();
    if (!hay.includes(q)) continue;
    // interest filter: any of the requested interests must appear
    if (wanted.length && !wanted.some((w) => lower.includes(w))) continue;

    const activeMs = lastActiveMsOf(u);
    if (onlineOnly && !(activeMs > 0 && Date.now() - activeMs < 2 * 60 * 1000)) continue;

    const isMatched = matchedIds.has(u.id);
    const prof = await publicUser(u, { isMatch: isMatched, viewerId: me.id });
    results.push({
      ...prof,
      interests,
      distance_km: distance,
      my_action: myActions.get(u.id) || null,
      is_match: isMatched,
      shared_interests: wanted.length
        ? interests.filter((i) => wanted.includes(String(i).toLowerCase()))
        : [],
      _activeMs: activeMs,
    });
  }

  if (sort === 'active') results.sort((a, b) => b._activeMs - a._activeMs);
  else if (sort === 'new') results.sort((a, b) => b.id - a.id);
  else results.sort((a, b) => (a.distance_km ?? 99999) - (b.distance_km ?? 99999));

  res.json(results.slice(0, limit).map(({ _activeMs, ...r }) => r));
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
  // Likes are a future premium feature. Until entitlements exist, expose only
  // the total count; never send liker IDs, names, photos, or profile data.
  const result = await db.get(
    `SELECT COUNT(*) AS count
     FROM likes l
     WHERE l.to_user = ? AND l.type = 'like'
       AND NOT EXISTS (
         SELECT 1 FROM likes own
         WHERE own.from_user = ? AND own.to_user = l.from_user AND own.type = 'like'
       )
       AND NOT EXISTS (
         SELECT 1 FROM blocks b
         WHERE (b.blocker_id = ? AND b.blocked_id = l.from_user)
            OR (b.blocker_id = l.from_user AND b.blocked_id = ?)
       )`,
    [req.user.id, req.user.id, req.user.id, req.user.id]
  );
  res.json({ count: Number(result.count) || 0 });
}));

app.post('/api/unlike', auth, writeLimiter, ah(async (req, res) => {
  const targetId = Number.parseInt((req.body || {}).userId, 10);
  if (!Number.isInteger(targetId) || targetId < 1 || targetId === req.user.id) return res.status(400).json({ error: 'Choose a valid user' });
  await db.run('DELETE FROM likes WHERE from_user = ? AND to_user = ?', [req.user.id, targetId]);
  io.to(`user:${targetId}`).emit('likes:changed');
  io.to(`user:${targetId}`).emit('matches:changed');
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
  io.to(`user:${req.user.id}`).emit('likes:changed');
  io.to(`user:${target}`).emit('likes:changed');
  io.to(`user:${req.user.id}`).emit('matches:changed');
  io.to(`user:${target}`).emit('matches:changed');
  res.json({ ok: true });
}));

app.post('/api/report', auth, reportLimiter, writeLimiter, ah(async (req, res) => {
  const { userId, reason, details } = req.body || {};
  const target = parseInt(userId);
  if (!Number.isInteger(target)) return res.status(400).json({ error: 'A valid user is required' });
  if (!reason) return res.status(400).json({ error: 'A reason is required' });
  if (target === req.user.id) return res.status(400).json({ error: 'You cannot report yourself' });
  const exists = await db.get('SELECT id FROM users WHERE id = ?', [target]);
  if (!exists) return res.status(404).json({ error: 'User not found' });
  const duplicate = await db.get(
    "SELECT id FROM reports WHERE reporter_id = ? AND reported_id = ? AND created_at > datetime('now', '-24 hours')",
    [req.user.id, target]
  );
  if (duplicate) return res.json({ ok: true, duplicate: true });
  await db.run('INSERT INTO reports (reporter_id, reported_id, reason, details) VALUES (?, ?, ?, ?)', [
    req.user.id, target, String(reason).slice(0, 100), String(details || '').slice(0, 1000),
  ]);
  void notifyAdminsOfReport().catch((error) => console.warn('[notify] Could not alert admins about report:', error.message));
  res.json({ ok: true });
}));

// Public contact route for privacy and account requests. Submissions are queued
// for authenticated admins; do not ask users to include sensitive information.
app.post('/api/support', supportLimiter, ah(async (req, res) => {
  const body = req.body || {};
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const category = typeof body.category === 'string' ? body.category : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address so we can respond' });
  if (!['privacy', 'account', 'safety', 'other'].includes(category)) return res.status(400).json({ error: 'Choose a request type' });
  if (message.length < 5 || message.length > 2000) return res.status(400).json({ error: 'Message must be between 5 and 2000 characters' });
  const recent = await db.get(
    "SELECT COUNT(*) AS c FROM support_requests WHERE email = ? AND created_at > datetime('now', '-1 hour')",
    [email]
  );
  if (Number(recent && recent.c) >= 3) {
    return res.status(429).json({ error: 'Too many support requests from this address. Please try again later.' });
  }
  await db.run('INSERT INTO support_requests (name, email, category, message) VALUES (?, ?, ?, ?)', [name, email, category, message]);
  res.json({ ok: true });
}));

// ---------- realtime ----------
io.use(async (socket, next) => {
  const token = (socket.handshake.auth && socket.handshake.auth.token) ||
    (!IS_PROD && socket.handshake.query.token) ||
    tokenFromCookie(socket.handshake.headers && socket.handshake.headers.cookie);
  if (!token) return next(new Error('No token'));
  try {
    socket.user = jwt.verify(token, JWT_SECRET);
    const account = await db.get('SELECT id, age, email_verified_at, is_banned, ban_until, session_version FROM users WHERE id = ?', [socket.user.id]);
    if (!account || !account.email_verified_at || accountIsSuspended(account) || !Number.isInteger(Number(account.age)) || Number(account.age) < 18) {
      return next(new Error('Account unavailable'));
    }
    if ((Number(account.session_version) || 0) !== (Number(socket.user.sv) || 0)) {
      return next(new Error('Invalid session'));
    }
    next();
  } catch {
    next(new Error('Invalid token'));
  }
});

const onlineUsers = new Map(); // userId -> connection count
const messageBuckets = new Map(); // userId -> recent send timestamps

// 10 messages per 10 seconds and 100 per hour, per account.
function messageAllowed(userId) {
  const now = Date.now();
  const b = messageBuckets.get(userId) || { times: [] };
  b.times = b.times.filter((t) => now - t < 60 * 60 * 1000);
  const burst = b.times.filter((t) => now - t < 10 * 1000).length;
  if (burst >= 10 || b.times.length >= 100) {
    messageBuckets.set(userId, b);
    return false;
  }
  b.times.push(now);
  messageBuckets.set(userId, b);
  return true;
}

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

  socket.on('chat-room:join', async ({ roomId } = {}, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const id = Number.parseInt(roomId, 10);
    if (!Number.isInteger(id) || id < 1) return reply({ error: 'Invalid room.' });
    try {
      const room = await db.get('SELECT id, name FROM chat_rooms WHERE id = ?', [id]);
      if (!room) return reply({ error: 'Room not found.' });
      for (const joined of socket.rooms) {
        if (joined.startsWith('chat-room:') && joined !== `chat-room:${id}`) await socket.leave(joined);
      }
      await socket.join(`chat-room:${id}`);
      const rows = await db.all(
        `SELECT m.id, m.room_id, m.sender_id, m.text, m.created_at,
           u.name AS sender_name, u.avatar_url AS sender_avatar_url
         FROM chat_room_messages m JOIN users u ON u.id = m.sender_id
         WHERE m.room_id = ? ORDER BY m.id DESC LIMIT 60`,
        [id]
      );
      const messages = rows.reverse().map((message) => ({ ...message, created_at: isoTime(message.created_at) }));
      reply({ ok: true, room, messages });
    } catch (error) {
      console.error('chat room join failed:', error.message);
      reply({ error: 'Could not join this room.' });
    }
  });

  socket.on('chat-room:leave', ({ roomId } = {}) => {
    const id = Number.parseInt(roomId, 10);
    if (Number.isInteger(id) && id > 0) socket.leave(`chat-room:${id}`);
  });

  socket.on('chat-room:send', async ({ roomId, text } = {}, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const id = Number.parseInt(roomId, 10);
    const messageText = String(text || '').trim();
    const socketRoom = `chat-room:${id}`;
    if (!Number.isInteger(id) || id < 1 || !messageText || messageText.length > 2000) {
      return reply({ error: 'Room messages must contain between 1 and 2,000 characters.' });
    }
    if (!socket.rooms.has(socketRoom)) return reply({ error: 'Join the room before sending a message.' });
    if (!messageAllowed(socket.user.id)) return reply({ error: 'Too many messages — slow down and try again shortly.' });
    try {
      const inserted = await db.run('INSERT INTO chat_room_messages (room_id, sender_id, text) VALUES (?, ?, ?)', [id, socket.user.id, messageText]);
      const message = await db.get(
        `SELECT m.id, m.room_id, m.sender_id, m.text, m.created_at,
           u.name AS sender_name, u.avatar_url AS sender_avatar_url
         FROM chat_room_messages m JOIN users u ON u.id = m.sender_id
         WHERE m.id = ?`,
        [inserted.lastInsertRowid]
      );
      const payload = { ...message, created_at: isoTime(message.created_at) };
      io.to(socketRoom).emit('chat-room:message', payload);
      reply({ ok: true, id: payload.id });
    } catch (error) {
      console.error('chat room message failed:', error.message);
      reply({ error: 'Message could not be sent.' });
    }
  });

  socket.on('message:send', async ({ toUserId, text } = {}, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const t = (text || '').trim();
    if (!t || !toUserId || t.length > 2000) return reply({ error: 'Invalid message' });
    if (!messageAllowed(socket.user.id)) return reply({ error: 'Too many messages — slow down and try again shortly.' });
    try {
      const targetId = parseInt(toUserId, 10);
      const result = await sendConversationMessage(socket.user.id, targetId, t);
      if (result.status) return reply({ error: result.error, code: result.code, unmatched_messages: result.quota });
      const payload = { ...publicMessage(result.message), created_at: isoTime(result.message.created_at) };
      io.to(`user:${targetId}`).emit('message:new', { ...payload, conversationWith: socket.user.id });
      socket.emit('message:new', { ...payload, conversationWith: targetId });
      void deliverUserNotification(targetId, 'message', { type: 'message', title: 'New message', body: 'You have a new message on KRAVE.', url: '/?tab=matches' });
      reply({ ok: true, is_match: result.matched, unmatched_messages: result.quota });
      void queueAiReply(targetId, socket.user.id);
    } catch (e) {
      console.error('socket message failed:', e.message);
      reply({ error: 'Message could not be sent' });
    }
  });

  socket.on('typing', async ({ toUserId, isTyping } = {}) => {
    if (!toUserId) return;
    const now = Date.now();
    if (now - (socket.lastTypingAt || 0) < 800) return;
    socket.lastTypingAt = now;
    try {
      const targetId = parseInt(toUserId, 10);
      if ((await blockedIds(socket.user.id)).has(targetId)) return;
      if (!(await isMatch(socket.user.id, targetId))) {
        const prior = await db.get(
          'SELECT id FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) LIMIT 1',
          [socket.user.id, targetId, targetId, socket.user.id]
        );
        const target = await db.get('SELECT is_hidden_from_discover FROM users WHERE id = ?', [targetId]);
        if (!prior || !target) return;
        const quota = await unmatchedMessageQuota(socket.user.id);
        if (!quota.unlimited && quota.remaining <= 0) return;
      }
    } catch { return; }
    io.to(`user:${toUserId}`).emit('typing', { fromUserId: socket.user.id, isTyping: !!isTyping });
  });
});

// Any unmatched /api path returns a fast JSON 404 instead of hanging.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// ---------- serve frontend ----------
const distPath = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(distPath)) {
  const noCache = (res) => res.set('Cache-Control', 'no-store, must-revalidate');
  app.get('/manifest.json', (req, res) => { noCache(res); res.sendFile(path.join(distPath, 'manifest.json')); });
  app.use(express.static(distPath, {
    maxAge: '1d',
    setHeaders: (res, filePath) => {
      if (/\.html$/.test(filePath)) noCache(res);
      else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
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
  if (res.headersSent) return next(err);
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ error: 'That upload is too large' });
  }
  if (err && (err.type === 'entity.parse.failed' || err.status === 400)) {
    return res.status(400).json({ error: 'Invalid request body' });
  }
  console.error('Unhandled route error:', err);
  res.status(500).json({ error: 'Something went wrong on our side' });
});

// ---------- boot ----------
async function start() {
  if (db.engine === 'postgres') {
    await db.migrate();
    console.log('Postgres schema ready');
  }
  await ensureDefaultChatRoom();
  if (storage.driver === 'r2') {
    const legacy = await db.all("SELECT url FROM photos WHERE url LIKE '/uploads/%' UNION SELECT avatar_url AS url FROM users WHERE avatar_url LIKE '/uploads/%'");
    let migrated = 0;
    for (const row of legacy) {
      let publicUrl;
      try { publicUrl = await storage.migrateLocalPhoto(row.url); }
      catch (error) {
        if (error.code === 'ENOENT') { console.warn('[storage] Legacy local photo file is missing; leaving its database URL unchanged'); continue; }
        throw error;
      }
      if (!publicUrl) continue;
      await db.run('UPDATE photos SET url = ? WHERE url = ?', [publicUrl, row.url]);
      await db.run('UPDATE users SET avatar_url = ? WHERE avatar_url = ?', [publicUrl, row.url]);
      await storage.deletePhoto(row.url);
      migrated += 1;
    }
    if (migrated) console.log(`[storage] Migrated ${migrated} legacy local photo URLs to R2`);
  }
  // Demo seeding is opt-in and never runs on production deployments.
  if (!IS_PROD && process.env.SEED_ON_EMPTY === 'true') {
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
