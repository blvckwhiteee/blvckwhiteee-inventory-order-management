import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { Client } from 'pg';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrl: string;
  }
}

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

/** Separate database for E2E: <TEST_DATABASE_URL database>_e2e, recreated on every run. */
const resolveE2eDatabaseUrl = (): URL => {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    throw new Error('TEST_DATABASE_URL is not set (see .env.example); E2E uses <its db>_e2e');
  }
  const url = new URL(testUrl);
  url.pathname = `${url.pathname}_e2e`;
  return url;
};

const adminQuery = async (databaseUrl: URL, sql: string): Promise<void> => {
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = '/postgres';
  adminUrl.search = '';
  const client = new Client({ connectionString: adminUrl.toString() });
  await client.connect();
  await client.query(sql);
  await client.end();
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

const waitForHealth = async (baseUrl: string, server: ChildProcess): Promise<void> => {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`API process exited with code ${server.exitCode} before becoming healthy`);
    }
    const healthy = await fetch(`${baseUrl}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`API did not become healthy at ${baseUrl}`);
};

/**
 * Starts the real API process (`node dist/src/index.js`, built by `npm run test:e2e`)
 * against a fresh, migrated and seeded database, and tears both down afterwards.
 */
export default async function setup(project: TestProject) {
  const databaseUrl = resolveE2eDatabaseUrl();
  const name = databaseUrl.pathname.slice(1);
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    throw new Error(`Unsupported E2E database name "${name}"`);
  }
  await adminQuery(databaseUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await adminQuery(databaseUrl, `CREATE DATABASE "${name}"`);

  const env = { ...process.env, DATABASE_URL: databaseUrl.toString() };
  const prismaCli = join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], { env, stdio: 'ignore' });
  execFileSync(process.execPath, [join('dist', 'src', 'db', 'seed.js')], { env, stdio: 'ignore' });

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [join('dist', 'src', 'index.js')], {
    env: { ...env, PORT: String(port), LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitForHealth(baseUrl, server);
  project.provide('baseUrl', baseUrl);

  return async () => {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
    await adminQuery(databaseUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  };
}
