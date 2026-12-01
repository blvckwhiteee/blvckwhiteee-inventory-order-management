import { afterAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { createPrismaClient } from '../src/db/prisma';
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

  it('logs an error with traceId when the server drops a pooled connection', async () => {
    await prisma.$queryRaw`SELECT 1`;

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
  });
});
