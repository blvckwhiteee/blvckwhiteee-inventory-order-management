import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createDbApp, prisma, resetDatabase } from './db-helpers';

describe('Catalog pages on PostgreSQL', () => {
  let app: App;

  beforeEach(async () => {
    await resetDatabase();
    await prisma.inventory.createMany({
      data: Array.from({ length: 230 }, (_, i) => ({
        sku: `PG-${String(230 - i).padStart(4, '0')}`,
        name: `Item ${i}`,
        stockQuantity: i,
      })),
    });
    app = createDbApp();
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('returns sku-ordered pages of at most 100 items and covers the table exactly once', async () => {
    const skus: string[] = [];
    const pageSizes: number[] = [];
    let url = '/inventory?limit=100';

    for (let requests = 0; requests < 10; requests += 1) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      const { items, nextCursor } = response.json();
      pageSizes.push(items.length);
      skus.push(...items.map((item: { sku: string }) => item.sku));
      if (nextCursor === null) {
        break;
      }
      url = `/inventory?limit=100&after=${encodeURIComponent(nextCursor)}`;
    }

    expect(pageSizes).toEqual([100, 100, 30]);
    expect(skus).toEqual(
      (await prisma.inventory.findMany({ orderBy: { sku: 'asc' } })).map((item) => item.sku),
    );
  });

  it('does not repeat or skip items when a new item is inserted before the cursor', async () => {
    const first = (await app.inject({ method: 'GET', url: '/inventory?limit=10' })).json();
    await prisma.inventory.create({ data: { sku: 'PG-0000', name: 'Inserted', stockQuantity: 1 } });

    const second = (
      await app.inject({ method: 'GET', url: `/inventory?limit=10&after=${first.nextCursor}` })
    ).json();

    expect(first.items.map((item: { sku: string }) => item.sku).at(-1)).toBe('PG-0010');
    expect(second.items[0].sku).toBe('PG-0011');
  });
});
