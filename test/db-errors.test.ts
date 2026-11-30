import { afterAll, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { buildApp } from '../src/app';
import { createContainer } from '../src/container';
import { mapDatabaseError } from '../src/db/db-error-mapper';
import { createPrismaClient } from '../src/db/prisma';
import { createLogger } from '../src/utils/logger';
import { USER_A, createTestApp } from './helpers';

const knownError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('test error', { code, clientVersion: 'test', meta });

const adapterMeta = (cause: Record<string, unknown>) => ({
  driverAdapterError: { name: 'DriverAdapterError', cause },
});

describe('mapDatabaseError', () => {
  it.each([
    [
      knownError('P2002', adapterMeta({ constraint: { index: 'Inventory_sku_key' } })),
      409,
      'SKU_ALREADY_EXISTS',
    ],
    [
      knownError('P2002', adapterMeta({ constraint: { index: 'Order_idempotencyKey_key' } })),
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
    ],
    [knownError('P2002'), 409, 'UNIQUE_CONSTRAINT_VIOLATION'],
    [
      knownError('P2003', adapterMeta({ constraint: { index: 'Order_userId_fkey' } })),
      404,
      'USER_NOT_FOUND',
    ],
    [knownError('P2003'), 404, 'RELATED_RECORD_NOT_FOUND'],
    [knownError('P2025'), 404, 'RECORD_NOT_FOUND'],
    [knownError('P1001'), 503, 'DATABASE_UNAVAILABLE'],
    [knownError('P1017'), 503, 'DATABASE_UNAVAILABLE'],
    [knownError('P2024'), 503, 'DATABASE_UNAVAILABLE'],
    [
      knownError('P2010', adapterMeta({ kind: 'DatabaseNotReachable' })),
      503,
      'DATABASE_UNAVAILABLE',
    ],
    [knownError('P2034'), 503, 'TRANSACTION_CONFLICT'],
    [
      new Prisma.PrismaClientInitializationError('cannot connect', 'test'),
      503,
      'DATABASE_UNAVAILABLE',
    ],
  ])('maps %s to %i %s', (error, statusCode, code) => {
    expect(mapDatabaseError(error)).toMatchObject({ statusCode, code });
  });

  it('ignores errors that are not database errors', () => {
    expect(mapDatabaseError(new Error('boom'))).toBeNull();
    expect(mapDatabaseError(knownError('P2010'))).toBeNull();
  });
});

describe('global error handler with database errors', () => {
  it('responds with the mapped status, code and traceId', async () => {
    const app = createTestApp();
    app.get('/probe/unique', async () => {
      throw knownError('P2002', adapterMeta({ constraint: { index: 'Inventory_sku_key' } }));
    });
    app.get('/probe/missing', async () => {
      throw knownError('P2025');
    });

    const unique = await app.inject({
      method: 'GET',
      url: '/probe/unique',
      headers: { 'x-trace-id': 'trace-db-1' },
    });
    const missing = await app.inject({ method: 'GET', url: '/probe/missing' });
    await app.close();

    expect(unique.statusCode).toBe(409);
    expect(unique.json()).toEqual({
      error: 'SKU_ALREADY_EXISTS',
      message: 'SKU already exists',
      traceId: 'trace-db-1',
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: 'RECORD_NOT_FOUND' });
  });

  describe('when PostgreSQL is unreachable', () => {
    const logger = createLogger({ level: 'silent' });
    const prisma = createPrismaClient('postgresql://user:pass@127.0.0.1:1/unreachable', logger);
    const app = buildApp(createContainer({ logger, prisma }));

    afterAll(async () => {
      await app.close();
      await prisma.$disconnect();
    });

    it('GET /inventory returns 503 with Retry-After', async () => {
      const response = await app.inject({ method: 'GET', url: '/inventory' });

      expect(response.statusCode).toBe(503);
      expect(response.headers['retry-after']).toBe('1');
      expect(response.json()).toMatchObject({
        error: 'DATABASE_UNAVAILABLE',
        traceId: expect.any(String),
      });
    });

    it('POST /orders returns 503 instead of 500 when the transaction cannot start', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/orders',
        headers: { 'x-user-id': USER_A, 'idempotency-key': 'db-down-key-1' },
        payload: { items: [{ inventoryId: USER_A, quantity: 1 }] },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: 'DATABASE_UNAVAILABLE' });
    });
  });
});
