import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { STAFF_ID, USER_A, USER_B, createItem, placeOrder } from '../test/helpers';
import { createDbApp, createUser, prisma, resetDatabase } from './db-helpers';

describe('Database failures on PostgreSQL', () => {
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

  it('maps a foreign key violation for an unknown user to 404 USER_NOT_FOUND', async () => {
    const item = await createItem(app, { sku: 'ERR-FK', stockQuantity: 5 });

    const response = await placeOrder(app, {
      userId: USER_B,
      items: [{ inventoryId: item.id, quantity: 1 }],
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: 'USER_NOT_FOUND' });
    const stored = await prisma.inventory.findUniqueOrThrow({ where: { id: item.id } });
    expect(stored.stockQuantity).toBe(5);
  });

  it('checks stock before the user FK: unknown user + short stock gives 409, as in memory mode', async () => {
    const item = await createItem(app, { sku: 'ERR-FK-LOW', stockQuantity: 1 });

    const response = await placeOrder(app, {
      userId: USER_B,
      items: [{ inventoryId: item.id, quantity: 2 }],
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'INSUFFICIENT_STOCK' });
  });

  it('denies inventory changes to a CUSTOMER (role read from the User table) with 403', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/inventory',
      headers: { 'x-user-id': USER_A },
      payload: { sku: 'ERR-ROLE', name: 'Role', stockQuantity: 1 },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: 'FORBIDDEN' });
    expect(await prisma.inventory.count()).toBe(0);
  });

  it('concurrent creates of one sku yield a single 201 and 409 SKU_ALREADY_EXISTS for the rest', async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.inject({
          method: 'POST',
          url: '/inventory',
          headers: { 'x-user-id': STAFF_ID },
          payload: { sku: 'ERR-DUP', name: 'Race', stockQuantity: 1 },
        }),
      ),
    );

    const statuses = responses.map((response) => response.statusCode).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    for (const response of responses.filter((r) => r.statusCode === 409)) {
      expect(response.json()).toMatchObject({ error: 'SKU_ALREADY_EXISTS' });
    }
    expect(await prisma.inventory.count()).toBe(1);
  });
});
