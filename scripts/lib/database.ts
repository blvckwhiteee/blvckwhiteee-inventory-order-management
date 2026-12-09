import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Client } from 'pg';

export const databaseNameOf = (databaseUrl: string): string =>
  new URL(databaseUrl).pathname.slice(1);

export const createDatabaseIfMissing = async (databaseUrl: string): Promise<void> => {
  const name = databaseNameOf(databaseUrl);
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    throw new Error(`Unsupported database name "${name}"`);
  }
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = '/postgres';
  adminUrl.search = '';

  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (existing.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${name}"`);
    }
  } finally {
    await admin.end();
  }
};

export const migrateDatabase = (databaseUrl: string): void => {
  execFileSync(
    process.execPath,
    [join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'],
    { env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'inherit' },
  );
};
