import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type App } from '../src/app';
import { createContainer, type Container } from '../src/container';
import { createLogger } from '../src/utils/logger';
import { USER_A, createItem, placeOrder } from '../test/helpers';
import { createUser, prisma, resetDatabase } from './db-helpers';

describe('Order cancellation on PostgreSQL', () => {
  let container: Container;
  let app: App;

  beforeEach(async () => {
    await resetDatabase();
    await createUser(USER_A);
    container = createContainer({ logger: createLogger({ level: 'silent' }), prisma });
    app = buildApp(container);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const stockOf = async (id: string) =>
    (await prisma.inventory.findUniqueOrThrow({ where: { id } })).stockQuantity;
  const statusOf = async (id: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).status;
  const cancel = (id: string) =>
    app.inject({ method: 'POST', url: `/orders/${id}/cancel`, headers: { 'x-user-id': USER_A } });

  it('cancels the order and returns the stock of every item', async () => {
    const first = await createItem(app, { sku: 'DBC-A', stockQuantity: 5 });
    const second = await createItem(app, { sku: 'DBC-B', stockQuantity: 5 });
    const order = await placeOrder(app, {
      items: [
        { inventoryId: first.id, quantity: 2 },
        { inventoryId: second.id, quantity: 4 },
      ],
    });

    const response = await cancel(order.json().id);

    expect(response.statusCode).toBe(200);
    expect(await statusOf(order.json().id)).toBe('CANCELLED');
    expect(await stockOf(first.id)).toBe(5);
    expect(await stockOf(second.id)).toBe(5);
  });

  it('rolls the status change back when returning the stock fails', async () => {
    const item = await createItem(app, { sku: 'DBC-FAIL', stockQuantity: 5 });
    const order = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });
    vi.spyOn(container.inventoryService, 'releaseStock').mockRejectedValueOnce(
      new Error('stock release failed'),
    );

    const response = await cancel(order.json().id);

    expect(response.statusCode).toBe(500);
    expect(await statusOf(order.json().id)).toBe('CREATED');
    expect(await stockOf(item.id)).toBe(3);
  });

  it('returns the stock exactly once when the same order is cancelled concurrently', async () => {
    const item = await createItem(app, { sku: 'DBC-RACE', stockQuantity: 5 });
    const order = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

    const responses = await Promise.all(Array.from({ length: 4 }, () => cancel(order.json().id)));

    const statuses = responses.map((response) => response.statusCode).sort();
    expect(statuses).toEqual([200, 409, 409, 409]);
    expect(await stockOf(item.id)).toBe(5);
  });
});
