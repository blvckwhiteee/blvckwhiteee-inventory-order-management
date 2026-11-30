import { randomUUID } from 'node:crypto';
import type { InMemoryStore } from '../../db/memory-store';
import type { AppLogger } from '../../utils/logger';
import type {
  CreateInventoryItemInput,
  IInventoryRepository,
  InventoryItem,
} from './inventory.types';

export class InMemoryInventoryRepository implements IInventoryRepository {
  constructor(
    private readonly store: InMemoryStore,
    private readonly logger: AppLogger,
  ) {}

  async findAll(): Promise<InventoryItem[]> {
    const items = [...this.store.inventory.values()]
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .map((item) => ({ ...item }));
    this.logger.debug({ count: items.length }, 'inventory.findAll');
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

  async decrementStock(id: string, quantity: number): Promise<boolean> {
    const item = this.store.inventory.get(id);
    const decremented = Boolean(item && item.stockQuantity >= quantity);
    if (item && decremented) {
      item.stockQuantity -= quantity;
    }
    this.logger.debug({ inventoryId: id, quantity, decremented }, 'inventory.decrementStock');
    return decremented;
  }
}
