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
    for (const line of dbLines) {
      expect(line.db).toMatchObject({ status: 'ok', durationMs: expect.any(Number) });
    }
  });
});
