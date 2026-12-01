import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from './test-database';

const createDatabaseIfMissing = async (databaseUrl: string): Promise<void> => {
  const url = new URL(databaseUrl);
  const name = url.pathname.slice(1);
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    throw new Error(`Unsupported test database name "${name}"`);
  }
  url.pathname = '/postgres';
  url.search = '';

  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (existing.rowCount === 0) {
    await admin.query(`CREATE DATABASE "${name}"`);
  }
  await admin.end();
};

/** Vitest global setup for `npm run test:db`: separate database + migrations. */
export default async function setup(): Promise<void> {
  const testDatabaseUrl = resolveTestDatabaseUrl();
  await createDatabaseIfMissing(testDatabaseUrl);

  execFileSync(
    process.execPath,
    [join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'],
    { env: { ...process.env, DATABASE_URL: testDatabaseUrl }, stdio: 'inherit' },
  );
}
