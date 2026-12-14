import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { USER_A, USER_B, createItem, createTestApp, createTestStore, placeOrder } from './helpers';

const stockOf = async (app: App, sku: string): Promise<number> => {
  const response = await app.inject({ method: 'GET', url: '/inventory?limit=100' });
  const items: { sku: string; stockQuantity: number }[] = response.json().items;
  return items.find((item) => item.sku === sku)?.stockQuantity ?? -1;
};

describe('Orders API (in-memory)', () => {
  let app: App;

  beforeEach(() => {
    app = createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('POST /orders', () => {
    it('creates an order and decrements stock', async () => {
      const item = await createItem(app, { sku: 'ORD-1', name: 'Widget', stockQuantity: 5 });

      const response = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        userId: USER_A,
        status: 'CREATED',
        createdAt: expect.any(String),
        items: [{ inventoryId: item.id, sku: 'ORD-1', name: 'Widget', quantity: 2 }],
      });
      expect(await stockOf(app, 'ORD-1')).toBe(3);
    });

    it('replays the same order for a repeated Idempotency-Key without decrementing again', async () => {
      const item = await createItem(app, { sku: 'IDEM', stockQuantity: 5 });
      const request = {
        idempotencyKey: 'idem-key-001',
        items: [{ inventoryId: item.id, quantity: 2 }],
      };

      const first = await placeOrder(app, request);
      const second = await placeOrder(app, request);

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(200);
      expect(second.json().id).toBe(first.json().id);
      expect(await stockOf(app, 'IDEM')).toBe(3);
    });

    it('rejects a replayed Idempotency-Key with a different body with 422 and keeps stock', async () => {
      const item = await createItem(app, { sku: 'IDEM-BODY', stockQuantity: 5 });
      await placeOrder(app, {
        idempotencyKey: 'body-key-01',
        items: [{ inventoryId: item.id, quantity: 1 }],
      });

      const response = await placeOrder(app, {
        idempotencyKey: 'body-key-01',
        items: [{ inventoryId: item.id, quantity: 3 }],
      });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: 'IDEMPOTENCY_KEY_REUSED' });
      expect(await stockOf(app, 'IDEM-BODY')).toBe(4);
    });

    it('replays an order created before the requestHash migration (empty fingerprint) with 200', async () => {
      const store = createTestStore();
      const legacyApp = createTestApp({ store });
      const item = await createItem(legacyApp, { sku: 'LEGACY', stockQuantity: 5 });
      store.orders.set('legacy-order', {
        id: 'legacy-order',
        userId: USER_A,
        idempotencyKey: 'legacy-key-01',
        requestHash: '',
        status: 'CREATED',
        createdAt: new Date(),
        items: [{ id: 'legacy-item', inventoryId: item.id, quantity: 1 }],
      });

      const replay = await placeOrder(legacyApp, {
        idempotencyKey: 'legacy-key-01',
        items: [{ inventoryId: item.id, quantity: 3 }],
      });
      const stock = await stockOf(legacyApp, 'LEGACY');
      await legacyApp.close();

      expect(replay.statusCode).toBe(200);
      expect(replay.json().id).toBe('legacy-order');
      expect(stock).toBe(5);
    });

    it('treats the same items in a different order as the same request', async () => {
      const first = await createItem(app, { sku: 'IDEM-ORD-A', stockQuantity: 5 });
      const second = await createItem(app, { sku: 'IDEM-ORD-B', stockQuantity: 5 });
      const items = [
        { inventoryId: first.id, quantity: 1 },
        { inventoryId: second.id, quantity: 2 },
      ];

      const created = await placeOrder(app, { idempotencyKey: 'order-key-01', items });
      const replay = await placeOrder(app, {
        idempotencyKey: 'order-key-01',
        items: [...items].reverse(),
      });

      expect(replay.statusCode).toBe(200);
      expect(replay.json().id).toBe(created.json().id);
    });

    it('scopes Idempotency-Key per user: the same key from another user creates its own order', async () => {
      const item = await createItem(app, { sku: 'IDEM-2', stockQuantity: 5 });
      const first = await placeOrder(app, {
        idempotencyKey: 'shared-key-1',
        items: [{ inventoryId: item.id, quantity: 1 }],
      });

      const response = await placeOrder(app, {
        userId: USER_B,
        idempotencyKey: 'shared-key-1',
        items: [{ inventoryId: item.id, quantity: 1 }],
      });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({ userId: USER_B });
      expect(response.json().id).not.toBe(first.json().id);
      expect(await stockOf(app, 'IDEM-2')).toBe(3);
    });

    it('returns 409 and keeps stock when there is not enough stock', async () => {
      const item = await createItem(app, { sku: 'LOW', stockQuantity: 1 });

      const response = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: 'INSUFFICIENT_STOCK' });
      expect(await stockOf(app, 'LOW')).toBe(1);
    });

    it('rolls back every decrement of a multi-item order when one item is short', async () => {
      const first = await createItem(app, { sku: 'MULTI-A', stockQuantity: 5 });
      const second = await createItem(app, { sku: 'MULTI-B', stockQuantity: 1 });

      const response = await placeOrder(app, {
        items: [
          { inventoryId: first.id, quantity: 2 },
          { inventoryId: second.id, quantity: 3 },
        ],
      });

      expect(response.statusCode).toBe(409);
      expect(await stockOf(app, 'MULTI-A')).toBe(5);
      expect(await stockOf(app, 'MULTI-B')).toBe(1);
      const orders = await app.inject({
        method: 'GET',
        url: '/orders',
        headers: { 'x-user-id': USER_A },
      });
      expect(orders.json()).toEqual([]);
    });

    it('never oversells under concurrent orders', async () => {
      const item = await createItem(app, { sku: 'RACE', stockQuantity: 3 });

      const responses = await Promise.all(
        Array.from({ length: 6 }, () =>
          placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] }),
        ),
      );

      expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(3);
      expect(responses.filter((response) => response.statusCode === 409)).toHaveLength(3);
      expect(await stockOf(app, 'RACE')).toBe(0);
    });

    it('returns 404 USER_NOT_FOUND for an unknown user and rolls the stock back', async () => {
      const item = await createItem(app, { sku: 'NO-USER', stockQuantity: 5 });

      const response = await placeOrder(app, {
        userId: '99999999-9999-4999-8999-999999999999',
        items: [{ inventoryId: item.id, quantity: 1 }],
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: 'USER_NOT_FOUND' });
      expect(await stockOf(app, 'NO-USER')).toBe(5);
    });

    it('checks stock before the user (FK on insert): unknown user + short stock gives 409', async () => {
      const item = await createItem(app, { sku: 'NO-USER-LOW', stockQuantity: 1 });

      const response = await placeOrder(app, {
        userId: '99999999-9999-4999-8999-999999999999',
        items: [{ inventoryId: item.id, quantity: 2 }],
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: 'INSUFFICIENT_STOCK' });
    });

    it('returns 404 for an unknown inventory item', async () => {
      const response = await placeOrder(app, {
        items: [{ inventoryId: '33333333-3333-4333-8333-333333333333', quantity: 1 }],
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: 'INVENTORY_NOT_FOUND' });
    });

    it('reports unknown items as 404 even when another item of the order is short', async () => {
      const short = await createItem(app, { sku: 'MIX-SHORT', stockQuantity: 1 });
      const unknownA = '55555555-5555-4555-8555-555555555555';
      const unknownB = '66666666-6666-4666-8666-666666666666';

      const response = await placeOrder(app, {
        items: [
          { inventoryId: short.id, quantity: 5 },
          { inventoryId: unknownA, quantity: 1 },
          { inventoryId: unknownB, quantity: 1 },
        ],
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({
        error: 'INVENTORY_NOT_FOUND',
        message: `Inventory items not found: ${unknownA}, ${unknownB}`,
      });
      expect(await stockOf(app, 'MIX-SHORT')).toBe(1);
    });

    it('names only the short items in 409 INSUFFICIENT_STOCK', async () => {
      const enough = await createItem(app, { sku: 'MIX-ENOUGH', stockQuantity: 10 });
      const lowA = await createItem(app, { sku: 'MIX-LOW-A', stockQuantity: 1 });
      const lowB = await createItem(app, { sku: 'MIX-LOW-B', stockQuantity: 1 });

      const response = await placeOrder(app, {
        items: [
          { inventoryId: lowA.id, quantity: 3 },
          { inventoryId: enough.id, quantity: 2 },
          { inventoryId: lowB.id, quantity: 3 },
        ],
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        error: 'INSUFFICIENT_STOCK',
        message: `Insufficient stock for inventory items: ${lowA.id}, ${lowB.id}`,
      });
      expect(await stockOf(app, 'MIX-ENOUGH')).toBe(10);
    });

    it('returns 400 for duplicated inventory items in one order', async () => {
      const item = await createItem(app, { sku: 'DUP-ITEM', stockQuantity: 5 });

      const response = await placeOrder(app, {
        items: [
          { inventoryId: item.id, quantity: 1 },
          { inventoryId: item.id, quantity: 1 },
        ],
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: 'VALIDATION_ERROR',
        message: 'Each inventoryId may appear only once',
      });
    });

    it.each([
      { name: 'missing x-user-id', headers: { 'idempotency-key': 'valid-key-1' } },
      {
        name: 'non-uuid x-user-id',
        headers: { 'x-user-id': 'abc', 'idempotency-key': 'valid-key-1' },
      },
      { name: 'missing Idempotency-Key', headers: { 'x-user-id': USER_A } },
      {
        name: 'short Idempotency-Key',
        headers: { 'x-user-id': USER_A, 'idempotency-key': 'short' },
      },
    ])('returns 400 for $name', async ({ headers }) => {
      const response = await app.inject({
        method: 'POST',
        url: '/orders',
        headers,
        payload: { items: [{ inventoryId: USER_A, quantity: 1 }] },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    });

    it.each([{ items: [] }, { items: [{ inventoryId: USER_A, quantity: 0 }] }, {}])(
      'returns 400 for invalid body %j',
      async (payload) => {
        const response = await app.inject({
          method: 'POST',
          url: '/orders',
          headers: { 'x-user-id': USER_A, 'idempotency-key': 'valid-key-2' },
          payload,
        });

        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
      },
    );
  });

  describe('GET /orders and GET /orders/:id', () => {
    it("lists only the current user's orders, newest first", async () => {
      const item = await createItem(app, { sku: 'LIST', stockQuantity: 10 });
      const first = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const second = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });
      await placeOrder(app, { userId: USER_B, items: [{ inventoryId: item.id, quantity: 1 }] });

      const response = await app.inject({
        method: 'GET',
        url: '/orders',
        headers: { 'x-user-id': USER_A },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().map((order: { id: string }) => order.id)).toEqual([
        second.json().id,
        first.json().id,
      ]);
    });

    it('lists orders created in the same millisecond by id descending', async () => {
      const store = createTestStore();
      const tieApp = createTestApp({ store });
      const item = await createItem(tieApp, { sku: 'TIE', stockQuantity: 10 });
      const ids: string[] = [];
      for (const quantity of [1, 2, 3]) {
        const created = await placeOrder(tieApp, { items: [{ inventoryId: item.id, quantity }] });
        ids.push(created.json().id);
      }
      const sameMoment = new Date('2026-01-01T00:00:00.000Z');
      store.orders.forEach((order) => {
        order.createdAt = sameMoment;
      });

      const response = await tieApp.inject({
        method: 'GET',
        url: '/orders',
        headers: { 'x-user-id': USER_A },
      });
      await tieApp.close();

      expect(response.json().map((order: { id: string }) => order.id)).toEqual(
        [...ids].sort().reverse(),
      );
    });

    it('returns 400 without x-user-id', async () => {
      const response = await app.inject({ method: 'GET', url: '/orders' });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    });

    it('returns an own order by id', async () => {
      const item = await createItem(app, { sku: 'GET-1', stockQuantity: 3 });
      const created = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] });

      const response = await app.inject({
        method: 'GET',
        url: `/orders/${created.json().id}`,
        headers: { 'x-user-id': USER_A },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(created.json());
    });

    it("returns 404 for another user's order and for a missing order", async () => {
      const item = await createItem(app, { sku: 'GET-2', stockQuantity: 3 });
      const created = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] });

      const foreign = await app.inject({
        method: 'GET',
        url: `/orders/${created.json().id}`,
        headers: { 'x-user-id': USER_B },
      });
      const missing = await app.inject({
        method: 'GET',
        url: '/orders/44444444-4444-4444-8444-444444444444',
        headers: { 'x-user-id': USER_A },
      });

      expect(foreign.statusCode).toBe(404);
      expect(foreign.json()).toMatchObject({ error: 'ORDER_NOT_FOUND' });
      expect(missing.statusCode).toBe(404);
    });

    it('returns 400 for a non-uuid order id', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/orders/not-a-uuid',
        headers: { 'x-user-id': USER_A },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    });
  });

  it('returns 404 ROUTE_NOT_FOUND with traceId for unknown routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      error: 'ROUTE_NOT_FOUND',
      traceId: expect.any(String),
    });
  });
});
