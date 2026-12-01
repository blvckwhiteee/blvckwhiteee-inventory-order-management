import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createContainer } from '../src/container';
import { createLogger } from '../src/utils/logger';
import { USER_A, createItem, placeOrder } from '../test/helpers';
import { createDbApp, createUser, prisma, resetDatabase } from './db-helpers';

describe('Order transactions on PostgreSQL', () => {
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

  const stockOf = async (id: string) =>
    (await prisma.inventory.findUniqueOrThrow({ where: { id } })).stockQuantity;

  it('never oversells when many orders compete for the same stock', async () => {
    const item = await createItem(app, { sku: 'TX-RACE', stockQuantity: 5 });

    const responses = await Promise.all(
      Array.from({ length: 12 }, () =>
        placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] }),
      ),
    );

    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(5);
    expect(responses.filter((response) => response.statusCode === 409)).toHaveLength(7);
    expect(await stockOf(item.id)).toBe(0);
    expect(await prisma.order.count()).toBe(5);
  });

  it('creates exactly one order for concurrent requests with the same Idempotency-Key', async () => {
    const item = await createItem(app, { sku: 'TX-IDEM', stockQuantity: 10 });

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        placeOrder(app, {
          idempotencyKey: 'tx-same-key-1',
          items: [{ inventoryId: item.id, quantity: 2 }],
        }),
      ),
    );

    const ids = new Set(responses.map((response) => response.json().id));
    expect(ids.size).toBe(1);
    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(1);
    expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(4);
    expect(await stockOf(item.id)).toBe(8);
    expect(await prisma.order.count()).toBe(1);
  });

  it('rolls back all decrements when one item of the order is short', async () => {
    const first = await createItem(app, { sku: 'TX-A', stockQuantity: 5 });
    const second = await createItem(app, { sku: 'TX-B', stockQuantity: 1 });

    const response = await placeOrder(app, {
      items: [
        { inventoryId: first.id, quantity: 2 },
        { inventoryId: second.id, quantity: 3 },
      ],
    });

    expect(response.statusCode).toBe(409);
    expect(await stockOf(first.id)).toBe(5);
    expect(await stockOf(second.id)).toBe(1);
    expect(await prisma.order.count()).toBe(0);
  });

  it('keeps InventoryService.reserveStock atomic when called directly', async () => {
    const first = await createItem(app, { sku: 'TX-DIRECT-A', stockQuantity: 5 });
    const second = await createItem(app, { sku: 'TX-DIRECT-B', stockQuantity: 1 });
    const { inventoryService } = createContainer({
      logger: createLogger({ level: 'silent' }),
      prisma,
    });

    await expect(
      inventoryService.reserveStock([
        { inventoryId: first.id, quantity: 2 },
        { inventoryId: second.id, quantity: 3 },
      ]),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    expect(await stockOf(first.id)).toBe(5);
    expect(await stockOf(second.id)).toBe(1);
  });
});
