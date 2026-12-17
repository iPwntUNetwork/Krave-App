// Quick end-to-end DB smoke test — works on SQLite or Postgres.
//   node scripts/db-check.js
const db = require('../db');
(async () => {
  if (db.engine === 'postgres') await db.migrate();
  const row = await db.get('SELECT COUNT(*) AS c FROM users');
  await db.get('SELECT email_verified_at, is_hidden_from_discover FROM users LIMIT 1');
  await db.get('SELECT is_unmatched FROM messages LIMIT 1');
  await db.get('SELECT COUNT(*) AS c FROM email_verification_tokens');
  await db.get('SELECT COUNT(*) AS c FROM live_sessions');
  console.log(`engine=${db.engine} users=${Number(row.c)} email_verification=schema-ok message_privacy=schema-ok live=schema-ok`);
  await db.close();
})().catch((e) => { console.error(e); process.exit(1); });
