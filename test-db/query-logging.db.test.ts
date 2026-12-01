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
      traceId: 'trace-rollback',
      db: { operation: 'transaction', status: 'rolled_back', errorCode: 'INSUFFICIENT_STOCK' },
    });
    expect(lines.some((line) => line.msg === 'transaction committed')).toBe(false);
  });
});
