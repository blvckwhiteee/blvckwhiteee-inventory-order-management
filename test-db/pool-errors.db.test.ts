import { afterAll, describe, expect, it, vi } from 'vitest';
import { Client, Pool } from 'pg';
import { createPoolErrorHandlers, createPrismaClient } from '../src/db/prisma';
import { contextStorage } from '../src/utils/context';
import { createLogger } from '../src/utils/logger';
import type { LogLine } from './db-helpers';
import { resolveTestDatabaseUrl } from './test-database';

const APPLICATION_NAME = 'pool-error-test';

describe('Connection pool errors', () => {
  const lines: (LogLine & { level: number })[] = [];
  const url = new URL(resolveTestDatabaseUrl());
  url.searchParams.set('application_name', APPLICATION_NAME);
  const logger = createLogger({
    destination: { write: (chunk: string) => lines.push(JSON.parse(chunk)) },
  });
  const prisma = createPrismaClient(url.toString(), logger);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('logs an idle pool error with traceId "system", not the traceId of the request that opened the connection', async () => {
    // The socket is created (and its callbacks bound) inside this finished request.
    await contextStorage.run({ traceId: 'req-stale' }, () => prisma.$queryRaw`SELECT 1`);

    const admin = new Client({ connectionString: resolveTestDatabaseUrl() });
    await admin.connect();
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1',
      [APPLICATION_NAME],
    );
    await admin.end();

    await vi.waitFor(
      () => {
        const errorLine = lines.find((line) => line.msg === 'db pool error');
        expect(errorLine).toMatchObject({ level: 50, traceId: 'system' });
      },
      { timeout: 3_000 },
    );
    expect(lines.some((line) => line.msg === 'db pool error' && line.traceId === 'req-stale')).toBe(
      false,
    );
  });

  it('keeps idle pool errors out of the request context even when pg binds the socket to it', async () => {
    // A plain pg Pool creates the socket inside the request, so its 'error'
    // callback runs with that request's AsyncLocalStorage store.
    const rawLines: (LogLine & { level: number })[] = [];
    const rawLogger = createLogger({
      destination: { write: (chunk: string) => rawLines.push(JSON.parse(chunk)) },
    });
    const rawUrl = new URL(resolveTestDatabaseUrl());
    rawUrl.searchParams.set('application_name', `${APPLICATION_NAME}-raw`);
    const pool = new Pool({ connectionString: rawUrl.toString() });
    pool.on('error', createPoolErrorHandlers(rawLogger).onPoolError);

    await contextStorage.run({ traceId: 'req-stale' }, () => pool.query('SELECT 1'));
    const admin = new Client({ connectionString: resolveTestDatabaseUrl() });
    await admin.connect();
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1',
      [`${APPLICATION_NAME}-raw`],
    );
    await admin.end();

    await vi.waitFor(
      () => expect(rawLines.find((line) => line.msg === 'db pool error')).toBeDefined(),
      { timeout: 3_000 },
    );
    await pool.end();
    expect(rawLines.find((line) => line.msg === 'db pool error')).toMatchObject({
      traceId: 'system',
    });
  });
});
