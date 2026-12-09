import { randomUUID } from 'node:crypto';
import type { InMemoryStore } from '../../db/memory-store';
import type { AppLogger } from '../../utils/logger';
import type {
  CatalogPageRequest,
  CreateInventoryItemInput,
  InventoryItem,
  InventoryRepository,
  StockReservation,
} from '@iom/inventory';

export class InMemoryInventoryRepository implements InventoryRepository {
  constructor(
    private readonly store: InMemoryStore,
    private readonly logger: AppLogger,
  ) {}

  async findPage({ after, limit }: CatalogPageRequest): Promise<InventoryItem[]> {
    const items = [...this.store.inventory.values()]
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .filter((item) => after === undefined || item.sku.localeCompare(after) > 0)
      .slice(0, limit)
      .map((item) => ({ ...item }));
    this.logger.debug({ count: items.length, limit, after: after ?? null }, 'inventory.findPage');
    return items;
  }

  async findBySku(sku: string): Promise<InventoryItem | null> {
    const item = [...this.store.inventory.values()].find((candidate) => candidate.sku === sku);
    this.logger.debug({ sku, found: Boolean(item) }, 'inventory.findBySku');
    return item ? { ...item } : null;
  }

  async findByIds(ids: string[]): Promise<InventoryItem[]> {
    const items = ids.flatMap((id) => {
      const item = this.store.inventory.get(id);
      return item ? [{ ...item }] : [];
    });
    this.logger.debug({ requested: ids.length, found: items.length }, 'inventory.findByIds');
    return items;
  }

  async create(input: CreateInventoryItemInput): Promise<InventoryItem> {
    const item: InventoryItem = { id: randomUUID(), ...input };
    this.store.inventory.set(item.id, item);
    this.logger.debug({ inventoryId: item.id, sku: item.sku }, 'inventory.create');
    return { ...item };
  }

  async decrementStock(items: StockReservation[]): Promise<string[]> {
    const decremented = items.flatMap(({ inventoryId, quantity }) => {
      const item = this.store.inventory.get(inventoryId);
      if (!item || item.stockQuantity < quantity) {
        return [];
      }
      item.stockQuantity -= quantity;
      return [inventoryId];
    });
    this.logger.debug(
      { requested: items.length, decremented: decremented.length },
      'inventory.decrementStock',
    );
    return decremented;
  }

  async incrementStock(items: StockReservation[]): Promise<string[]> {
    const incremented = items.flatMap(({ inventoryId, quantity }) => {
      const item = this.store.inventory.get(inventoryId);
      if (!item) {
        return [];
      }
      item.stockQuantity += quantity;
      return [inventoryId];
    });
    this.logger.debug(
      { requested: items.length, incremented: incremented.length },
      'inventory.incrementStock',
    );
    return incremented;
  }
}
