import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InventoryError,
  createInventoryService,
  type AccessPolicy,
  type CreateInventoryItemInput,
  type InventoryItem,
  type InventoryLogger,
  type InventoryRepository,
  type InventoryService,
  type StockReservation,
  type TransactionManager,
} from '../src';

class FakeRepository implements InventoryRepository {
  readonly items = new Map<string, InventoryItem>();
  readonly calls: string[] = [];

  constructor(private readonly transactions: FakeTransactions) {}

  async findAll(): Promise<InventoryItem[]> {
    return [...this.items.values()].sort((a, b) => a.sku.localeCompare(b.sku));
  }

  async findBySku(sku: string): Promise<InventoryItem | null> {
    return [...this.items.values()].find((item) => item.sku === sku) ?? null;
  }

  async findByIds(ids: string[]): Promise<InventoryItem[]> {
    return ids.flatMap((id) => {
      const item = this.items.get(id);
      return item ? [{ ...item }] : [];
    });
  }

  async create(input: CreateInventoryItemInput): Promise<InventoryItem> {
    const item = { id: `id-${input.sku}`, ...input };
    this.items.set(item.id, item);
    return item;
  }

  async decrementStock(items: StockReservation[]): Promise<string[]> {
    this.calls.push(`decrement in transaction: ${this.transactions.depth > 0}`);
    return items
      .filter(({ inventoryId, quantity }) => {
        const item = this.items.get(inventoryId);
        if (!item || item.stockQuantity < quantity) {
          return false;
        }
        item.stockQuantity -= quantity;
        return true;
      })
      .map(({ inventoryId }) => inventoryId);
  }

  async incrementStock(items: StockReservation[]): Promise<string[]> {
    this.calls.push(`increment in transaction: ${this.transactions.depth > 0}`);
    return items
      .filter(({ inventoryId, quantity }) => {
        const item = this.items.get(inventoryId);
        if (item) {
          item.stockQuantity += quantity;
        }
        return Boolean(item);
      })
      .map(({ inventoryId }) => inventoryId);
  }
}

class FakeTransactions implements TransactionManager {
  depth = 0;
  runs = 0;

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.runs += 1;
    this.depth += 1;
    try {
      return await work();
    } finally {
      this.depth -= 1;
    }
  }
}

const silentLogger = (): InventoryLogger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() });

describe('@iom/inventory InventoryService on fake ports', () => {
  let transactions: FakeTransactions;
  let repository: FakeRepository;
  let access: { requireRole: ReturnType<typeof vi.fn> };
  let logger: InventoryLogger;
  let service: InventoryService;

  const seed = (...items: InventoryItem[]) =>
    items.forEach((item) => repository.items.set(item.id, { ...item }));

  beforeEach(() => {
    transactions = new FakeTransactions();
    repository = new FakeRepository(transactions);
    access = { requireRole: vi.fn().mockResolvedValue('staff-1') };
    logger = silentLogger();
    service = createInventoryService({
      repository,
      transactions,
      access: access as AccessPolicy,
      logger,
    });
    seed(
      { id: 'a', sku: 'A', name: 'Apple', stockQuantity: 5 },
      { id: 'b', sku: 'B', name: 'Banana', stockQuantity: 1 },
    );
  });

  it('lists the catalog from the repository', async () => {
    expect((await service.list()).map((item) => item.id)).toEqual(['a', 'b']);
  });

  describe('create', () => {
    it('requires STAFF before touching the repository and logs the new item', async () => {
      const item = await service.create({ sku: 'C', name: 'Cherry', stockQuantity: 3 });

      expect(access.requireRole).toHaveBeenCalledWith('STAFF');
      expect(item).toEqual({ id: 'id-C', sku: 'C', name: 'Cherry', stockQuantity: 3 });
      expect(logger.info).toHaveBeenCalledWith({ inventoryId: 'id-C' }, 'inventory item created');
    });

    it('rejects a duplicated sku with SKU_ALREADY_EXISTS', async () => {
      await expect(service.create({ sku: 'A', name: 'Other', stockQuantity: 1 })).rejects.toEqual(
        new InventoryError('SKU_ALREADY_EXISTS', 'SKU "A" already exists'),
      );
    });

    it('does not create anything when the access policy rejects', async () => {
      access.requireRole.mockRejectedValue(new Error('forbidden'));

      await expect(service.create({ sku: 'C', name: 'Cherry', stockQuantity: 3 })).rejects.toThrow(
        'forbidden',
      );
      expect(repository.items.has('id-C')).toBe(false);
    });
  });

  describe('reserveStock', () => {
    it('decrements all items in one transaction and logs the item count', async () => {
      await service.reserveStock([
        { inventoryId: 'a', quantity: 2 },
        { inventoryId: 'b', quantity: 1 },
      ]);

      expect(repository.items.get('a')?.stockQuantity).toBe(3);
      expect(repository.items.get('b')?.stockQuantity).toBe(0);
      expect(transactions.runs).toBe(1);
      expect(repository.calls).toEqual(['decrement in transaction: true']);
      expect(logger.info).toHaveBeenCalledWith({ itemCount: 2 }, 'stock reserved');
    });

    it('reports every missing item with INVENTORY_NOT_FOUND', async () => {
      await expect(
        service.reserveStock([
          { inventoryId: 'x', quantity: 1 },
          { inventoryId: 'a', quantity: 1 },
          { inventoryId: 'y', quantity: 1 },
        ]),
      ).rejects.toEqual(
        new InventoryError('INVENTORY_NOT_FOUND', 'Inventory items not found: x, y'),
      );
    });

    it('prefers INVENTORY_NOT_FOUND over INSUFFICIENT_STOCK when both happen', async () => {
      await expect(
        service.reserveStock([
          { inventoryId: 'b', quantity: 5 },
          { inventoryId: 'x', quantity: 1 },
        ]),
      ).rejects.toMatchObject({
        code: 'INVENTORY_NOT_FOUND',
        message: 'Inventory items not found: x',
      });
    });

    it('reports every short item with INSUFFICIENT_STOCK', async () => {
      await expect(
        service.reserveStock([
          { inventoryId: 'a', quantity: 9 },
          { inventoryId: 'b', quantity: 2 },
        ]),
      ).rejects.toEqual(
        new InventoryError('INSUFFICIENT_STOCK', 'Insufficient stock for inventory items: a, b'),
      );
    });

    it('rejects a duplicated inventoryId before opening a transaction', async () => {
      await expect(
        service.reserveStock([
          { inventoryId: 'a', quantity: 1 },
          { inventoryId: 'a', quantity: 1 },
        ]),
      ).rejects.toEqual(
        new InventoryError('DUPLICATE_INVENTORY_ID', 'Each inventoryId may appear only once'),
      );
      expect(transactions.runs).toBe(0);
    });
  });

  describe('restock', () => {
    it('requires STAFF, increments the item and returns it', async () => {
      const item = await service.restock('b', 4);

      expect(access.requireRole).toHaveBeenCalledWith('STAFF');
      expect(item).toEqual({ id: 'b', sku: 'B', name: 'Banana', stockQuantity: 5 });
      expect(logger.info).toHaveBeenCalledWith(
        { inventoryId: 'b', quantity: 4 },
        'inventory item restocked',
      );
    });

    it('rejects an unknown item with INVENTORY_NOT_FOUND', async () => {
      await expect(service.restock('x', 1)).rejects.toEqual(
        new InventoryError('INVENTORY_NOT_FOUND', 'Inventory item x not found'),
      );
    });
  });

  describe('releaseStock', () => {
    it('increments all items in one transaction', async () => {
      await service.releaseStock([
        { inventoryId: 'a', quantity: 1 },
        { inventoryId: 'b', quantity: 2 },
      ]);

      expect(repository.items.get('a')?.stockQuantity).toBe(6);
      expect(repository.items.get('b')?.stockQuantity).toBe(3);
      expect(repository.calls).toEqual(['increment in transaction: true']);
      expect(logger.info).toHaveBeenCalledWith({ itemCount: 2 }, 'stock released');
    });

    it('fails with STOCK_RELEASE_FAILED when an item is gone', async () => {
      await expect(
        service.releaseStock([
          { inventoryId: 'a', quantity: 1 },
          { inventoryId: 'x', quantity: 1 },
        ]),
      ).rejects.toEqual(
        new InventoryError('STOCK_RELEASE_FAILED', 'Failed to return stock for every item'),
      );
    });

    it('rejects a duplicated inventoryId before opening a transaction', async () => {
      await expect(
        service.releaseStock([
          { inventoryId: 'a', quantity: 1 },
          { inventoryId: 'a', quantity: 1 },
        ]),
      ).rejects.toMatchObject({ code: 'DUPLICATE_INVENTORY_ID' });
      expect(transactions.runs).toBe(0);
    });
  });

  it('exposes the error code and a stable name on InventoryError', () => {
    const error = new InventoryError('INSUFFICIENT_STOCK', 'short');

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'InventoryError',
      code: 'INSUFFICIENT_STOCK',
      message: 'short',
    });
  });
});
