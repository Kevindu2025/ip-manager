import { Pool } from 'pg';
import fs from 'fs';
import path from 'path';

async function init() {
  const adminPool = new Pool({
    host: 'localhost',
    port: 5432,
    database: 'postgres',
    user: 'postgres',
  });

  try {
    await adminPool.query(`CREATE USER ipmanager WITH PASSWORD 'ipmanager_secret'`);
    console.log('✓ User created');
  } catch (e: unknown) {
    const err = e as { code?: string; message: string };
    if (err.code === '42710') console.log('→ User exists');
    else throw e;
  }

  try {
    await adminPool.query('CREATE DATABASE ip_manager OWNER ipmanager');
    console.log('✓ Database created');
  } catch (e: unknown) {
    const err = e as { code?: string; message: string };
    if (err.code === '42P04') console.log('→ Database exists');
    else throw e;
  }
  await adminPool.end();

  const dbPool = new Pool({
    host: 'localhost',
    port: 5432,
    database: 'ip_manager',
    user: 'postgres',
  });
  const schema = fs.readFileSync(path.resolve('src/server/schema.sql'), 'utf-8');
  for (const stmt of schema.split(';').filter((s) => s.trim())) {
    try {
      await dbPool.query(stmt + ';');
    } catch (e: unknown) {
      const err = e as { code?: string; message: string };
      if (err.code === '42P07' || err.code === '42710') {
        // table or index already exists — skip
      } else {
        throw e;
      }
    }
  }
  console.log('✓ Schema loaded');

  await dbPool.query('GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ipmanager');
  await dbPool.query('GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ipmanager');
  await dbPool.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ipmanager');
  await dbPool.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ipmanager');
  // The app user runs additive runtime migrations (ALTER TABLE ... ADD COLUMN),
  // which require table ownership — grant ownership of app tables to ipmanager.
  for (const tbl of ['hosts', 'files', 'download_tokens', 'activity_logs']) {
    await dbPool.query(`ALTER TABLE ${tbl} OWNER TO ipmanager`);
  }
  console.log('✓ Privileges granted');
  await dbPool.end();

  const testPool = new Pool({
    host: 'localhost',
    port: 5432,
    database: 'ip_manager',
    user: 'ipmanager',
    password: 'ipmanager_secret',
  });
  const r = await testPool.query('SELECT COUNT(*) as cnt FROM activity_logs');
  console.log('✓ Tables verified:', JSON.stringify(r.rows[0]));
  await testPool.end();

  console.log('Database initialization complete!');
}

init().catch((e) => {
  console.error('FAIL:', (e as Error).message);
  process.exit(1);
});
