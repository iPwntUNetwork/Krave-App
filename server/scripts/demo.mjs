import EmbeddedPostgres from 'embedded-postgres';
import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DEMO_PGDATA || path.join(serverDir, '.demo-postgres');
const uploadsDir = process.env.DEMO_UPLOADS_DIR || path.join(serverDir, '.demo-uploads');
const port = Number(process.env.DEMO_PGPORT || 55432);
const password = process.env.DEMO_POSTGRES_PASSWORD || 'krave-demo-local-only';
const databaseUrl = `postgresql://krave:${encodeURIComponent(password)}@127.0.0.1:${port}/krave`;

await mkdir(dataDir, { recursive: true });
await mkdir(uploadsDir, { recursive: true });
const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'krave',
  password,
  port,
  persistent: true,
  autoRehydrateSymlinks: true,
});

let app;
let shuttingDown = false;
async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (app && app.exitCode == null) {
    app.kill('SIGTERM');
    await new Promise((resolve) => app.once('exit', resolve));
  }
  await pg.stop().catch(() => {});
  process.exit(code);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { void shutdown(0); });
}

try {
  try { await access(path.join(dataDir, 'PG_VERSION')); }
  catch { await pg.initialise(); }
  await pg.start();
  const client = pg.getPgClient('postgres', '127.0.0.1');
  await client.connect();
  const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', ['krave']);
  await client.end();
  if (!found.rowCount) await pg.createDatabase('krave');

  const env = {
    ...process.env,
    NODE_ENV: 'development',
    DEMO_AUTH_ENABLED: 'true',
    PORT: process.env.PORT || '3000',
    JWT_SECRET: process.env.JWT_SECRET || 'local-krave-demo-secret-not-for-production',
    DATABASE_URL: databaseUrl,
    DATABASE_SSL: 'false',
    SEED_ON_EMPTY: process.env.SEED_ON_EMPTY === 'true' ? 'true' : 'false',
    UPLOADS_DIR: uploadsDir,
  };
  console.log(`[demo] PostgreSQL ready on 127.0.0.1:${port}`);
  console.log(env.SEED_ON_EMPTY === 'true'
    ? '[demo] Sample profiles seeded; use the development-only demo button to preview the app.'
    : '[demo] Clean database mode; create an account to start. Set SEED_ON_EMPTY=true to add throwaway sample profiles.');
  app = spawn(process.execPath, ['index.js'], { cwd: serverDir, env, stdio: 'inherit' });
  app.once('error', (error) => { console.error('[demo] Could not start API:', error); void shutdown(1); });
  app.once('exit', (code) => { void shutdown(code ?? 1); });
} catch (error) {
  console.error('[demo] Startup failed:', error);
  await shutdown(1);
}
