import { describe, expect, it } from 'vitest';
import { createContainer } from '../src/container';
import { InMemoryStore } from '../src/db/memory-store';
import { createLogger } from '../src/utils/logger';

describe('InventoryService.reserveStock called directly (outside OrdersService)', () => {
  it('is atomic on its own: a short second item leaves the first one untouched', async () => {
    const store = new InMemoryStore();
    store.inventory.set('a', { id: 'a', sku: 'A', name: 'A', stockQuantity: 5 });
    store.inventory.set('b', { id: 'b', sku: 'B', name: 'B', stockQuantity: 1 });
    const { inventoryService } = createContainer({
      logger: createLogger({ level: 'silent' }),
      store,
    });

    await expect(
      inventoryService.reserveStock([
        { inventoryId: 'a', quantity: 2 },
        { inventoryId: 'b', quantity: 3 },
      ]),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    expect(store.inventory.get('a')?.stockQuantity).toBe(5);
    expect(store.inventory.get('b')?.stockQuantity).toBe(1);
  });

  it('rejects a duplicated inventoryId with DUPLICATE_INVENTORY_ID instead of a misleading INSUFFICIENT_STOCK', async () => {
    const store = new InMemoryStore();
    store.inventory.set('a', { id: 'a', sku: 'A', name: 'A', stockQuantity: 5 });
    const { inventoryService } = createContainer({
      logger: createLogger({ level: 'silent' }),
      store,
    });

    await expect(
      inventoryService.reserveStock([
        { inventoryId: 'a', quantity: 1 },
        { inventoryId: 'a', quantity: 1 },
      ]),
    ).rejects.toMatchObject({ code: 'DUPLICATE_INVENTORY_ID' });
    expect(store.inventory.get('a')?.stockQuantity).toBe(5);
  });

  it('releaseStock rejects a duplicated inventoryId before touching the stock', async () => {
    const store = new InMemoryStore();
    store.inventory.set('a', { id: 'a', sku: 'A', name: 'A', stockQuantity: 5 });
    const { inventoryService } = createContainer({
      logger: createLogger({ level: 'silent' }),
      store,
    });

    await expect(
      inventoryService.releaseStock([
        { inventoryId: 'a', quantity: 1 },
        { inventoryId: 'a', quantity: 1 },
      ]),
    ).rejects.toMatchObject({ code: 'DUPLICATE_INVENTORY_ID' });
    expect(store.inventory.get('a')?.stockQuantity).toBe(5);
  });

  it('releaseStock fails with STOCK_RELEASE_FAILED and rolls back when an item is gone', async () => {
    const store = new InMemoryStore();
    store.inventory.set('a', { id: 'a', sku: 'A', name: 'A', stockQuantity: 5 });
    const { inventoryService } = createContainer({
      logger: createLogger({ level: 'silent' }),
      store,
    });

    await expect(
      inventoryService.releaseStock([
        { inventoryId: 'a', quantity: 2 },
        { inventoryId: 'missing', quantity: 1 },
      ]),
    ).rejects.toMatchObject({ code: 'STOCK_RELEASE_FAILED' });
    expect(store.inventory.get('a')?.stockQuantity).toBe(5);
  });
});
