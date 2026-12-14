import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { requestFingerprint } from '../src/modules/orders/orders.service';
import {
  countLoadDataset,
  readLoadFixtures,
  seedLoadDataset,
  type LoadDatasetSize,
} from '../scripts/lib/load-dataset';
import { prisma, resetDatabase } from './db-helpers';
import { resolveTestDatabaseUrl } from './test-database';

const size: LoadDatasetSize = { customers: 20, staff: 2, items: 50, orders: 300 };

describe('load dataset (npm run db:seed:load) on PostgreSQL', () => {
  const client = new Client({ connectionString: resolveTestDatabaseUrl() });

  beforeAll(async () => {
    await client.connect();
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await client.end();
    await prisma.$disconnect();
  });

  it('creates the requested users, items and orders with 1-3 distinct items each', async () => {
    const counts = await seedLoadDataset(client, size);

    expect(counts).toEqual({
      customers: 20,
      staff: 2,
      items: 50,
      orders: 300,
      orderItems: counts.orderItems,
    });
    expect(counts.orderItems).toBeGreaterThanOrEqual(300);
    expect(counts.orderItems).toBeLessThanOrEqual(900);

    const perOrder = await client.query<{ items: string; distinctItems: string }>(
      `SELECT count(*) AS items, count(DISTINCT "inventoryId") AS "distinctItems"
         FROM "OrderItem" GROUP BY "orderId"`,
    );
    expect(perOrder.rows).toHaveLength(300);
    for (const row of perOrder.rows) {
      expect(Number(row.items)).toBeGreaterThanOrEqual(1);
      expect(Number(row.items)).toBeLessThanOrEqual(3);
      expect(row.distinctItems).toBe(row.items);
    }
  });

  it('stores the same requestHash as requestFingerprint of the order items', async () => {
    await seedLoadDataset(client, size);

    const orders = await prisma.order.findMany({ include: { items: true } });
    expect(orders).toHaveLength(300);
    for (const order of orders) {
      expect(order.requestHash).toBe(
        requestFingerprint(
          order.items.map(({ inventoryId, quantity }) => ({ inventoryId, quantity })),
        ),
      );
    }
  });

  it('is idempotent and deterministic: a second run recreates the same rows', async () => {
    await seedLoadDataset(client, size);
    const first = await readLoadFixtures(client, 50);
    const firstCounts = await countLoadDataset(client);

    await seedLoadDataset(client, size);

    expect(await countLoadDataset(client)).toEqual(firstCounts);
    expect(await readLoadFixtures(client, 50)).toEqual(first);
  });

  it('keeps rows that do not belong to the load dataset', async () => {
    const before = await prisma.user.count();

    await seedLoadDataset(client, size);
    await seedLoadDataset(client, size);

    expect(await prisma.user.count()).toBe(before + 22);
  });

  it('exports fixtures with every customer and item and a sample of own orders', async () => {
    await seedLoadDataset(client, size);

    const fixtures = await readLoadFixtures(client, 10);

    expect(fixtures.customers).toHaveLength(20);
    expect(fixtures.staff).toHaveLength(2);
    expect(fixtures.inventory).toHaveLength(50);
    expect(fixtures.hotInventoryId).toBe(fixtures.inventory[0]);
    expect(fixtures.orders).toHaveLength(10);
    for (const order of fixtures.orders) {
      expect(fixtures.customers).toContain(order.userId);
    }
  });
});
