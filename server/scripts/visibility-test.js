// Local API smoke test for account visibility, moderation profile-text edits, and account deletion.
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
let moderatorId;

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
  const moderatorEmail = `visibility-moderator-${suffix}@example.test`;
  const moderator = await db.run(
    `INSERT INTO users (email, password_hash, name, age, gender, city, lat, lng, email_verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [moderatorEmail, 'test-hash', 'Visibility Moderator', 35, 'Non-binary', 'Melbourne CBD', -37.8136, 144.9631]
  );
  moderatorId = moderator.lastInsertRowid;

  const authToken = (id) => jwt.sign({ id, sv: 1 }, secret, { expiresIn: '5m' });
  const env = { ...process.env, PORT: String(port), JWT_SECRET: secret, NODE_ENV: 'development', STORAGE_DRIVER: 'local', UPLOADS_DIR: process.env.UPLOADS_DIR || '/tmp/krave-visibility-test-uploads', SEED_ON_EMPTY: 'false', ADMIN_EMAILS: moderatorEmail };
  server = spawn(process.execPath, ['index.js'], { cwd: __dirname + '/..', env, stdio: 'ignore' });
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert((await fetch(`${base}/api/health`)).ok, 'API did not become ready');

  const viewerToken = authToken(viewerId);
  const targetToken = authToken(targetId);
  const moderatorToken = authToken(moderatorId);
  const nonAdminEdit = await request(`/api/admin/users/${targetId}/profile-text`, viewerToken, {
    method: 'PATCH', body: JSON.stringify({ name: 'Edited Member', bio: 'Clean bio' }),
  });
  assert(nonAdminEdit.status === 403, 'Non-admin account could edit another member’s profile text');
  const profileTextEdit = await request(`/api/admin/users/${targetId}/profile-text`, moderatorToken, {
    method: 'PATCH', body: JSON.stringify({ name: 'Visibility Clean Member', bio: 'Cleaned profile description' }),
  });
  assert(profileTextEdit.status === 200 && profileTextEdit.data.name === 'Visibility Clean Member' && profileTextEdit.data.bio === 'Cleaned profile description', 'Moderator could not edit member name and bio');
  const selfAdminEdit = await request(`/api/admin/users/${moderatorId}/profile-text`, moderatorToken, {
    method: 'PATCH', body: JSON.stringify({ name: 'Self Edit', bio: '' }),
  });
  assert(selfAdminEdit.status === 400, 'Moderator was allowed to edit their own profile text through moderation');
  const discovery = await request('/api/discover?maxDistance=500', viewerToken);
  assert(discovery.status === 200 && discovery.data.some((u) => u.id === targetId), 'Visible account was not returned by Discover');
  const search = await request('/api/search?q=Visibility&distance=500', viewerToken);
  assert(search.status === 200 && search.data.some((u) => u.id === targetId), 'Visible account was not returned by Search');
  const nearby = await request('/api/nearby?distance=50', viewerToken);
  assert(nearby.status === 200 && nearby.data.some((u) => u.id === targetId), 'Visible account was not returned by Nearby');

  const hide = await request('/api/me', targetToken, { method: 'PUT', body: JSON.stringify({ is_hidden_from_discover: true }) });
  assert(hide.status === 200 && hide.data.is_hidden_from_discover === true, 'Profile hide setting did not persist');
  const hiddenDiscovery = await request('/api/discover?maxDistance=500', viewerToken);
  assert(hiddenDiscovery.status === 200 && !hiddenDiscovery.data.some((u) => u.id === targetId), 'Hidden account still appears in Discover');
  const hiddenSearch = await request('/api/search?q=Visibility&distance=500', viewerToken);
  assert(hiddenSearch.status === 200 && !hiddenSearch.data.some((u) => u.id === targetId), 'Hidden account still appears in Search');
  const hiddenNearby = await request('/api/nearby?distance=50', viewerToken);
  assert(hiddenNearby.status === 200 && !hiddenNearby.data.some((u) => u.id === targetId), 'Hidden account still appears in Nearby');
  const hiddenConversation = await request(`/api/messages/${targetId}`, viewerToken);
  assert(hiddenConversation.status === 404, 'Hidden profile can be contacted through the message endpoint');
  const blockedSwipe = await request('/api/swipe', viewerToken, { method: 'POST', body: JSON.stringify({ userId: targetId, type: 'like' }) });
  assert(blockedSwipe.status === 404, 'A stale client could still swipe on a hidden account');

  const unhide = await request('/api/me', targetToken, { method: 'PUT', body: JSON.stringify({ is_hidden_from_discover: false }) });
  assert(unhide.status === 200 && unhide.data.is_hidden_from_discover === false, 'Profile visibility could not be restored');
  const visibleAgain = await request('/api/discover?maxDistance=500', viewerToken);
  assert(visibleAgain.status === 200 && visibleAgain.data.some((u) => u.id === targetId), 'Account did not reappear after restoring visibility');
  const nearbyAgain = await request('/api/nearby?distance=50', viewerToken);
  assert(nearbyAgain.status === 200 && nearbyAgain.data.some((u) => u.id === targetId), 'Account did not reappear in Nearby');

  for (let i = 1; i <= 3; i += 1) {
    const sent = await request(`/api/messages/${targetId}`, viewerToken, { method: 'POST', body: JSON.stringify({ text: `Free intro ${i}` }) });
    assert(sent.status === 200 && sent.data.is_unmatched === 1 && sent.data.unmatched_messages.remaining === 3 - i, `Free unmatched message ${i} was not accepted or quota is wrong`);
  }
  const exhausted = await request(`/api/messages/${targetId}`, viewerToken, { method: 'POST', body: JSON.stringify({ text: 'Fourth free intro' }) });
  assert(exhausted.status === 429 && exhausted.data.code === 'UNMATCHED_MESSAGE_LIMIT', 'Fourth unmatched message was not blocked');
  const introThread = await request(`/api/messages/${viewerId}`, targetToken);
  assert(introThread.status === 200 && introThread.data.messages?.length === 3 && !introThread.data.is_match, `Recipient could not view/reply to the intro conversation: ${introThread.status} ${JSON.stringify(introThread.data)}`);
  const conversations = await request('/api/matches', viewerToken);
  assert(conversations.status === 200 && conversations.data.some((row) => row.id === targetId && !row.is_match), 'Unmatched intro chat did not appear in Chats');

  await db.run("INSERT INTO likes (from_user, to_user, type) VALUES (?, ?, 'like')", [viewerId, targetId]);
  await db.run("INSERT INTO likes (from_user, to_user, type) VALUES (?, ?, 'like')", [targetId, viewerId]);
  const matchedSend = await request(`/api/messages/${targetId}`, viewerToken, { method: 'POST', body: JSON.stringify({ text: 'Matched messages are unlimited' }) });
  assert(matchedSend.status === 200 && matchedSend.data.is_match && matchedSend.data.is_unmatched === 0, 'Matched message did not bypass the unmatched-message cap');

  const deleteResult = await request('/api/me', targetToken, { method: 'DELETE' });
  assert(deleteResult.status === 200 && deleteResult.data.ok, 'Self-service account deletion endpoint failed');
  targetId = null;
  assert(!await db.get('SELECT id FROM users WHERE id = ?', [target.lastInsertRowid]), 'Deleted account remains in the database');
  const remainingMessages = await db.get('SELECT COUNT(*) AS c FROM messages WHERE sender_id = ? OR receiver_id = ?', [viewerId, viewerId]);
  assert(Number(remainingMessages.c) === 0, 'Account deletion did not remove associated conversations');
  console.log('visibility=discover-search-hide-unhide-ok nearby=ok unmatched_messages=3-per-24h match-unlimited=ok account_deletion=cascade-ok');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  if (server) server.kill('SIGTERM');
  if (targetId) await db.run('DELETE FROM users WHERE id = ?', [targetId]).catch(() => {});
  if (moderatorId) await db.run('DELETE FROM users WHERE id = ?', [moderatorId]).catch(() => {});
  if (viewerId) await db.run('DELETE FROM users WHERE id = ?', [viewerId]).catch(() => {});
  await db.close().catch(() => {});
});
