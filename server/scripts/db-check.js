// Quick end-to-end DB smoke test — works on SQLite or Postgres.
//   node scripts/db-check.js
const db = require('../db');
(async () => {
  if (db.engine === 'postgres') await db.migrate();
  const row = await db.get('SELECT COUNT(*) AS c FROM users');
  console.log(`engine=${db.engine} users=${Number(row.c)}`);
  await db.close();
})().catch((e) => { console.error(e); process.exit(1); });
