// Local API smoke test for account visibility and account deletion.
// Run with an isolated local PostgreSQL demo database, never production.
if (process.env.NODE_ENV === 'production' || process.env.VISIBILITY_TEST_CONFIRM !== 'local') {
  throw new Error('Safety check: run only with NODE_ENV=development and VISIBILITY_TEST_CONFIRM=local');
}
const databaseUrl = new URL(process.env.DATABASE_URL || '');
if (!['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)) {
  throw new Error('Safety check: this test only runs against a local PostgreSQL database');
}
const db = require('../db');
const jwt = require('jsonwebtoken');
const { spawn } = require('node:child_process');

const port = Number(process.env.VISIBILITY_TEST_PORT || 3199);
const base = `http://127.0.0.1:${port}`;
const secret = process.env.JWT_SECRET || 'visibility-test-secret-not-for-production';
let server;
let viewerId;
let targetId;

async function request(path, token, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

(async () => {
  if (db.engine !== 'postgres') throw new Error('Set DATABASE_URL to an isolated PostgreSQL demo database before running this test.');
  await db.migrate();
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const viewer = await db.run(
    `INSERT INTO users (email, password_hash, name, age, gender, city, lat, lng, email_verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [`visibility-viewer-${suffix}@example.test`, 'test-hash', 'Visibility Viewer', 30, 'Female', 'Melbourne CBD', -37.8136, 144.9631]
  );
  viewerId = viewer.lastInsertRowid;
  const target = await db.run(
    `INSERT INTO users (email, password_hash, name, age, gender, city, lat, lng, email_verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [`visibility-target-${suffix}@example.test`, 'test-hash', 'Visibility Target', 31, 'Male', 'Melbourne CBD', -37.8136, 144.9631]
  );
  targetId = target.lastInsertRowid;

  const authToken = (id) => jwt.sign({ id, sv: 1 }, secret, { expiresIn: '5m' });
  const env = { ...process.env, PORT: String(port), JWT_SECRET: secret, NODE_ENV: 'development', STORAGE_DRIVER: 'local', UPLOADS_DIR: process.env.UPLOADS_DIR || '/tmp/krave-visibility-test-uploads', SEED_ON_EMPTY: 'false' };
  server = spawn(process.execPath, ['index.js'], { cwd: __dirname + '/..', env, stdio: 'ignore' });
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert((await fetch(`${base}/api/health`)).ok, 'API did not become ready');

  const viewerToken = authToken(viewerId);
  const targetToken = authToken(targetId);
  const discovery = await request('/api/discover?maxDistance=500', viewerToken);
  assert(discovery.status === 200 && discovery.data.some((u) => u.id === targetId), 'Visible account was not returned by Discover');
  const search = await request('/api/search?q=Visibility&distance=500', viewerToken);
  assert(search.status === 200 && search.data.some((u) => u.id === targetId), 'Visible account was not returned by Search');

  const hide = await request('/api/me', targetToken, { method: 'PUT', body: JSON.stringify({ is_hidden_from_discover: true }) });
  assert(hide.status === 200 && hide.data.is_hidden_from_discover === true, 'Profile hide setting did not persist');
  const hiddenDiscovery = await request('/api/discover?maxDistance=500', viewerToken);
  assert(hiddenDiscovery.status === 200 && !hiddenDiscovery.data.some((u) => u.id === targetId), 'Hidden account still appears in Discover');
  const hiddenSearch = await request('/api/search?q=Visibility&distance=500', viewerToken);
  assert(hiddenSearch.status === 200 && !hiddenSearch.data.some((u) => u.id === targetId), 'Hidden account still appears in Search');
  const blockedSwipe = await request('/api/swipe', viewerToken, { method: 'POST', body: JSON.stringify({ userId: targetId, type: 'like' }) });
  assert(blockedSwipe.status === 404, 'A stale client could still swipe on a hidden account');

  const unhide = await request('/api/me', targetToken, { method: 'PUT', body: JSON.stringify({ is_hidden_from_discover: false }) });
  assert(unhide.status === 200 && unhide.data.is_hidden_from_discover === false, 'Profile visibility could not be restored');
  const visibleAgain = await request('/api/discover?maxDistance=500', viewerToken);
  assert(visibleAgain.status === 200 && visibleAgain.data.some((u) => u.id === targetId), 'Account did not reappear after restoring visibility');

  const deleteResult = await request('/api/me', targetToken, { method: 'DELETE' });
  assert(deleteResult.status === 200 && deleteResult.data.ok, 'Self-service account deletion endpoint failed');
  targetId = null;
  assert(!await db.get('SELECT id FROM users WHERE id = ?', [target.lastInsertRowid]), 'Deleted account remains in the database');
  console.log('visibility=discover-search-hide-unhide-ok account_deletion=ok');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  if (server) server.kill('SIGTERM');
  if (targetId) await db.run('DELETE FROM users WHERE id = ?', [targetId]).catch(() => {});
  if (viewerId) await db.run('DELETE FROM users WHERE id = ?', [viewerId]).catch(() => {});
  await db.close().catch(() => {});
});
