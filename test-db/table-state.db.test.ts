import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { requestFingerprint } from '../src/modules/orders/orders.service';
import { USER_A, createItem, placeOrder } from '../test/helpers';
import { createDbApp, createTracedDbApp, createUser, prisma, resetDatabase } from './db-helpers';

/**
 * HTTP requests against the real PostgreSQL schema (applied migrations),
 * asserting the rows of Inventory, Order and OrderItem before and after.
 */
const tableState = async () => ({
  orders: await prisma.order.findMany({ orderBy: { createdAt: 'asc' } }),
  orderItems: await prisma.orderItem.findMany({ orderBy: { quantity: 'asc' } }),
  stock: Object.fromEntries(
    (await prisma.inventory.findMany()).map((item) => [item.sku, item.stockQuantity]),
  ),
});

describe('Table state around HTTP requests on PostgreSQL', () => {
  let app: App;

  beforeEach(async () => {
    await resetDatabase();
    await createUser(USER_A);
    app = createDbApp();
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('POST /orders writes one Order, one OrderItem per position and decrements Inventory', async () => {
    const bolt = await createItem(app, { sku: 'TS-BOLT', stockQuantity: 10 });
    const nut = await createItem(app, { sku: 'TS-NUT', stockQuantity: 4 });
    const items = [
      { inventoryId: bolt.id, quantity: 3 },
      { inventoryId: nut.id, quantity: 1 },
    ];
    expect(await tableState()).toMatchObject({ orders: [], orderItems: [] });

    const response = await placeOrder(app, { idempotencyKey: 'ts-key-0001', items });

    expect(response.statusCode).toBe(201);
    const after = await tableState();
    expect(after.orders).toEqual([
      expect.objectContaining({
        id: response.json().id,
        userId: USER_A,
        idempotencyKey: 'ts-key-0001',
        requestHash: requestFingerprint(items),
        status: 'CREATED',
      }),
    ]);
    expect(
      after.orderItems.map(({ orderId, inventoryId, quantity }) => ({
        orderId,
        inventoryId,
        quantity,
      })),
    ).toEqual([
      { orderId: response.json().id, inventoryId: nut.id, quantity: 1 },
      { orderId: response.json().id, inventoryId: bolt.id, quantity: 3 },
    ]);
    expect(after.stock).toEqual({ 'TS-BOLT': 7, 'TS-NUT': 3 });
  });

  it('a replay with the same Idempotency-Key adds no rows and does not touch Inventory', async () => {
    const bolt = await createItem(app, { sku: 'TS-IDEM', stockQuantity: 10 });
    const request = {
      idempotencyKey: 'ts-key-0002',
      items: [{ inventoryId: bolt.id, quantity: 2 }],
    };
    await placeOrder(app, request);
    const before = await tableState();

    const replay = await placeOrder(app, request);

    expect(replay.statusCode).toBe(200);
    expect(await tableState()).toEqual(before);
  });

  it('a failed order rolls back completely: no Order, no OrderItem, Inventory unchanged', async () => {
    const plenty = await createItem(app, { sku: 'TS-PLENTY', stockQuantity: 10 });
    const scarce = await createItem(app, { sku: 'TS-SCARCE', stockQuantity: 1 });
    const before = await tableState();

    const response = await placeOrder(app, {
      items: [
        { inventoryId: plenty.id, quantity: 5 },
        { inventoryId: scarce.id, quantity: 2 },
      ],
    });

    expect(response.statusCode).toBe(409);
    expect(await tableState()).toEqual(before);
  });

  it('cancellation flips the status, keeps the OrderItem rows and returns the stock', async () => {
    const bolt = await createItem(app, { sku: 'TS-CANCEL', stockQuantity: 10 });
    const order = await placeOrder(app, { items: [{ inventoryId: bolt.id, quantity: 4 }] });
    const before = await tableState();

    const response = await app.inject({
      method: 'POST',
      url: `/orders/${order.json().id}/cancel`,
      headers: { 'x-user-id': USER_A },
    });

    expect(response.statusCode).toBe(200);
    const after = await tableState();
    expect(after.orders.map((row) => row.status)).toEqual(['CANCELLED']);
    expect(after.orderItems).toEqual(before.orderItems);
    expect(after.stock).toEqual({ 'TS-CANCEL': 10 });
  });

  it('logs every DB operation of a cancellation with the request traceId and its result', async () => {
    const traced = createTracedDbApp();
    const bolt = await createItem(traced.app, { sku: 'TS-TRACE', stockQuantity: 10 });
    const order = await placeOrder(traced.app, { items: [{ inventoryId: bolt.id, quantity: 2 }] });
    traced.lines.length = 0;

    const response = await traced.app.inject({
      method: 'POST',
      url: `/orders/${order.json().id}/cancel`,
      headers: { 'x-user-id': USER_A },
    });
    await traced.close();

    const traceId = response.headers['x-trace-id'];
    const dbLines = traced.lines.filter((line) => line.db);
    expect(traced.lines.every((line) => line.traceId === traceId)).toBe(true);
    expect(
      dbLines.map(
        (line) =>
          `${line.db?.model ?? 'raw'}.${line.db?.operation}:${line.db?.rows ?? line.db?.status}`,
      ),
    ).toEqual([
      'Order.findUnique:1',
      'Order.updateMany:1',
      'raw.$queryRaw:1',
      'raw.transaction:committed',
    ]);
  });
});
