import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
      knownError(
        'P2002',
        adapterMeta({ constraint: { index: 'Order_userId_idempotencyKey_key' } }),
      ),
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
      knownError('P2010', adapterMeta({ kind: 'postgres', originalCode: '57014' })),
      503,
      'DATABASE_TIMEOUT',
    ],
    [new Error('Connection terminated due to connection timeout'), 503, 'DATABASE_UNAVAILABLE'],
    [new Error('timeout exceeded when trying to connect'), 503, 'DATABASE_UNAVAILABLE'],
    [new Error('Query read timeout'), 503, 'DATABASE_UNAVAILABLE'],
    [new Error('Connection terminated unexpectedly'), 503, 'DATABASE_UNAVAILABLE'],
    [knownError('ECONNREFUSED'), 503, 'DATABASE_UNAVAILABLE'],
    [knownError('ECONNRESET'), 503, 'DATABASE_UNAVAILABLE'],
    [
      new Prisma.PrismaClientInitializationError('cannot connect', 'test'),
      503,
      'DATABASE_UNAVAILABLE',
    ],
  ])('maps %s to %i %s', (error, statusCode, code) => {
    expect(mapDatabaseError(error)).toMatchObject({ statusCode, code });
  });

  // Every connection-level code and adapter kind is mapped explicitly: a code
  // dropped from the lists would otherwise turn a DB outage into a 500.
  it.each([
    'P1001',
    'P1002',
    'P1008',
    'P1017',
    'P2024',
    'P2028',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EPIPE',
  ])('maps connection error code %s to 503 DATABASE_UNAVAILABLE', (code) => {
    expect(mapDatabaseError(knownError(code))).toMatchObject({
      statusCode: 503,
      code: 'DATABASE_UNAVAILABLE',
    });
  });

  it.each(['DatabaseNotReachable', 'ConnectionClosed', 'SocketTimeout'])(
    'maps driver adapter kind %s to 503 DATABASE_UNAVAILABLE',
    (kind) => {
      expect(mapDatabaseError(knownError('P2010', adapterMeta({ kind })))).toMatchObject({
        statusCode: 503,
        code: 'DATABASE_UNAVAILABLE',
      });
    },
  );

  it('maps the OrderItem -> Inventory foreign key to 404 INVENTORY_NOT_FOUND', () => {
    expect(
      mapDatabaseError(
        knownError('P2003', adapterMeta({ constraint: { index: 'OrderItem_inventoryId_fkey' } })),
      ),
    ).toMatchObject({ statusCode: 404, code: 'INVENTORY_NOT_FOUND' });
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
      traceId: unique.headers['x-trace-id'],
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

  describe('when the database host accepts TCP but never answers', () => {
    const logger = createLogger({ level: 'silent' });
    const sockets = new Set<Socket>();
    const silentServer: Server = createServer((socket) => sockets.add(socket));
    let prisma: ReturnType<typeof createPrismaClient>;
    let app: ReturnType<typeof buildApp>;

    beforeAll(async () => {
      await new Promise<void>((resolve) => silentServer.listen(0, '127.0.0.1', resolve));
      const { port } = silentServer.address() as AddressInfo;
      prisma = createPrismaClient(`postgresql://user:pass@127.0.0.1:${port}/silent`, logger, {
        max: 2,
        connectTimeoutMs: 300,
        statementTimeoutMs: 1_000,
      });
      app = buildApp(createContainer({ logger, prisma }));
    });

    afterAll(async () => {
      await app.close();
      await prisma.$disconnect();
      sockets.forEach((socket) => socket.destroy());
      await new Promise((resolve) => silentServer.close(resolve));
    });

    it('fails fast with 503 after the connect timeout instead of hanging', async () => {
      const startedAt = performance.now();
      const response = await app.inject({ method: 'GET', url: '/inventory' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: 'DATABASE_UNAVAILABLE' });
      expect(performance.now() - startedAt).toBeLessThan(3_000);
    });
  });

  describe('when the server is down or drops connections (as with `docker compose stop`)', () => {
    const logger = createLogger({ level: 'silent' });
    const droppingServer: Server = createServer((socket) => socket.destroy());
    const clients: ReturnType<typeof createPrismaClient>[] = [];
    const apps: ReturnType<typeof buildApp>[] = [];

    const appFor = (url: string) => {
      const prisma = createPrismaClient(url, logger, {
        max: 2,
        connectTimeoutMs: 1_000,
        statementTimeoutMs: 1_000,
      });
      const app = buildApp(createContainer({ logger, prisma }));
      clients.push(prisma);
      apps.push(app);
      return app;
    };

    beforeAll(async () => {
      await new Promise<void>((resolve) => droppingServer.listen(0, '127.0.0.1', resolve));
    });

    afterAll(async () => {
      await Promise.all(apps.map((app) => app.close()));
      await Promise.all(clients.map((client) => client.$disconnect()));
      await new Promise((resolve) => droppingServer.close(resolve));
    });

    it('maps a refused connection via `localhost` (ECONNREFUSED / P1001) to 503', async () => {
      const app = appFor('postgresql://user:pass@localhost:1/down');

      const response = await app.inject({ method: 'GET', url: '/inventory' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: 'DATABASE_UNAVAILABLE' });
    });

    it('maps a connection dropped by the server during the handshake to 503', async () => {
      const { port } = droppingServer.address() as AddressInfo;
      const app = appFor(`postgresql://user:pass@127.0.0.1:${port}/dropping`);

      const response = await app.inject({ method: 'GET', url: '/inventory' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: 'DATABASE_UNAVAILABLE' });
    });
  });
});
