import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { USER_A, createItem, placeOrder } from '../test/helpers';
import { createTracedDbApp, createUser, prisma, resetDatabase } from './db-helpers';

describe('Prisma query logging and N+1', () => {
  beforeEach(async () => {
    await resetDatabase();
    await createUser(USER_A);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('GET /orders loads orders with items in one DB operation regardless of order count', async () => {
    const { app, lines, close } = createTracedDbApp();
    const item = await createItem(app, { sku: 'N1-1', stockQuantity: 10 });
    for (let i = 0; i < 4; i += 1) {
      await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] });
    }
    lines.length = 0;

    const response = await app.inject({
      method: 'GET',
      url: '/orders',
      headers: { 'x-trace-id': 'trace-n-plus-one', 'x-user-id': USER_A },
    });
    await close();

    expect(response.json()).toHaveLength(4);
    const dbLines = lines.filter((line) => line.db);
    expect(dbLines.map((line) => line.db && `${line.db.model}.${line.db.operation}`)).toEqual([
      'Order.findMany',
    ]);
  });

  it('POST /orders runs the same DB operations for 1 and for 5 items (no per-item queries)', async () => {
    const { app, lines, close } = createTracedDbApp();
    const items: Awaited<ReturnType<typeof createItem>>[] = [];
    for (let i = 0; i < 5; i += 1) {
      items.push(await createItem(app, { sku: `N1-ITEM-${i}`, stockQuantity: 10 }));
    }

    const queriesFor = async (count: number): Promise<string[]> => {
      lines.length = 0;
      const response = await placeOrder(app, {
        items: items.slice(0, count).map((item) => ({ inventoryId: item.id, quantity: 1 })),
      });
      expect(response.statusCode).toBe(201);
      return lines
        .filter((line) => line.msg === 'db query')
        .map((line) => `${line.db?.model ?? 'raw'}.${line.db?.operation}`);
    };

    const single = await queriesFor(1);
    const five = await queriesFor(5);
    await close();

    expect(single).toEqual(['Order.findUnique', 'raw.$queryRaw', 'Order.create']);
    expect(five).toEqual(single);
    // The decrement line reports its result: one updated row per order item.
    const decrementLine = lines.find((line) => line.db?.operation === '$queryRaw');
    expect(decrementLine?.db).toMatchObject({ status: 'ok', rows: 5 });
    expect(lines.find((line) => line.db?.operation === 'findUnique')?.db).toMatchObject({
      rows: 0,
    });
  });

  it('logs every DB operation of a request with its traceId, duration and status', async () => {
    const { app, lines, close } = createTracedDbApp();
    const item = await createItem(app, { sku: 'LOG-DB', stockQuantity: 1 });
    lines.length = 0;

    await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] });
    await close();

    const dbLines = lines.filter((line) => line.db);
    expect(dbLines.length).toBeGreaterThanOrEqual(3);
    const traceId = lines[0].traceId;
    expect(traceId).toMatch(/^[0-9a-f-]{36}$/);
    for (const line of lines) {
      expect(line.traceId).toBe(traceId);
    }
    for (const line of dbLines.filter((dbLine) => dbLine.msg === 'db query')) {
      expect(line.db).toMatchObject({ status: 'ok', durationMs: expect.any(Number) });
    }
    expect(lines.find((line) => line.msg === 'transaction committed')?.db).toMatchObject({
      operation: 'transaction',
      status: 'committed',
      attempt: 1,
    });
  });

  it('logs the rollback of a failed order with the same traceId and the error code', async () => {
    const { app, lines, close } = createTracedDbApp();
    const item = await createItem(app, { sku: 'LOG-RB', stockQuantity: 1 });
    lines.length = 0;

    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: {
        'x-trace-id': 'trace-rollback',
        'x-user-id': USER_A,
        'idempotency-key': 'rb-key-01',
      },
      payload: { items: [{ inventoryId: item.id, quantity: 5 }] },
    });
    await close();

    expect(response.statusCode).toBe(409);
    const rollback = lines.find((line) => line.msg === 'transaction rolled back');
    expect(rollback).toMatchObject({
      traceId: response.headers['x-trace-id'],
      correlationId: 'trace-rollback',
      db: { operation: 'transaction', status: 'rolled_back', errorCode: 'INSUFFICIENT_STOCK' },
    });
    expect(lines.some((line) => line.msg === 'transaction committed')).toBe(false);
  });
});
