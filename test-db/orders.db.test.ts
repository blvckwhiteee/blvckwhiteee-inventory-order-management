import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { USER_A, USER_B, createItem, placeOrder } from '../test/helpers';
import { createDbApp, createUser, prisma, resetDatabase } from './db-helpers';

describe('Orders API on PostgreSQL', () => {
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

  it('creates an order, persists items and decrements stock', async () => {
    const item = await createItem(app, { sku: 'DB-1', name: 'Disk', stockQuantity: 5 });

    const created = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

    expect(created.statusCode).toBe(201);
    expect(created.json().items).toEqual([
      { inventoryId: item.id, sku: 'DB-1', name: 'Disk', quantity: 2 },
    ]);
    const stored = await prisma.inventory.findUniqueOrThrow({ where: { id: item.id } });
    expect(stored.stockQuantity).toBe(3);

    const byId = await app.inject({
      method: 'GET',
      url: `/orders/${created.json().id}`,
      headers: { 'x-user-id': USER_A },
    });
    expect(byId.json()).toEqual(created.json());
  });

  it('lists orders of the user with their items', async () => {
    const item = await createItem(app, { sku: 'DB-2', stockQuantity: 10 });
    await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

    const response = await app.inject({
      method: 'GET',
      url: '/orders',
      headers: { 'x-user-id': USER_A },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(2);
    expect(
      response.json().map((order: { items: { quantity: number }[] }) => order.items[0].quantity),
    ).toEqual([2, 1]);
  });

  it('lists orders created in the same millisecond by id descending', async () => {
    const item = await createItem(app, { sku: 'DB-TIE', stockQuantity: 10 });
    const ids: string[] = [];
    for (const quantity of [1, 2, 3]) {
      const created = await placeOrder(app, { items: [{ inventoryId: item.id, quantity }] });
      ids.push(created.json().id);
    }
    await prisma.order.updateMany({ data: { createdAt: new Date('2026-01-01T00:00:00.000Z') } });

    const response = await app.inject({
      method: 'GET',
      url: '/orders',
      headers: { 'x-user-id': USER_A },
    });

    expect(response.json().map((order: { id: string }) => order.id)).toEqual(
      [...ids].sort().reverse(),
    );
  });

  it('replays a sequential repeat of the same Idempotency-Key', async () => {
    const item = await createItem(app, { sku: 'DB-3', stockQuantity: 5 });
    const request = {
      idempotencyKey: 'db-idem-key-1',
      items: [{ inventoryId: item.id, quantity: 2 }],
    };

    const first = await placeOrder(app, request);
    const second = await placeOrder(app, request);

    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    const stored = await prisma.inventory.findUniqueOrThrow({ where: { id: item.id } });
    expect(stored.stockQuantity).toBe(3);
  });

  it('scopes Idempotency-Key per user (unique on userId + idempotencyKey)', async () => {
    await createUser(USER_B);
    const item = await createItem(app, { sku: 'DB-5', stockQuantity: 5 });
    const items = [{ inventoryId: item.id, quantity: 1 }];

    const own = await placeOrder(app, { idempotencyKey: 'db-shared-key', items });
    const foreign = await placeOrder(app, {
      userId: USER_B,
      idempotencyKey: 'db-shared-key',
      items,
    });

    expect(own.statusCode).toBe(201);
    expect(foreign.statusCode).toBe(201);
    expect(foreign.json().id).not.toBe(own.json().id);
    expect(await prisma.order.count()).toBe(2);
  });

  it('stores the request fingerprint and rejects a replay with a different body (422)', async () => {
    const item = await createItem(app, { sku: 'DB-6', stockQuantity: 5 });
    await placeOrder(app, {
      idempotencyKey: 'db-body-key',
      items: [{ inventoryId: item.id, quantity: 1 }],
    });

    const response = await placeOrder(app, {
      idempotencyKey: 'db-body-key',
      items: [{ inventoryId: item.id, quantity: 4 }],
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: 'IDEMPOTENCY_KEY_REUSED' });
    const stored = await prisma.order.findFirstOrThrow();
    expect(stored.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: item.id } })).stockQuantity,
    ).toBe(4);
  });

  it('returns 409 when stock is insufficient', async () => {
    const item = await createItem(app, { sku: 'DB-4', stockQuantity: 1 });

    const response = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'INSUFFICIENT_STOCK' });
  });
});
