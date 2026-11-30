import type { PrismaClient } from '@prisma/client';
import type { AppLogger } from '../../utils/logger';
import type {
  CreateInventoryItemInput,
  IInventoryRepository,
  InventoryItem,
} from './inventory.types';

export class PrismaInventoryRepository implements IInventoryRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: AppLogger,
  ) {}

  async findAll(): Promise<InventoryItem[]> {
    const items = await this.prisma.inventory.findMany({ orderBy: { sku: 'asc' } });
    this.logger.debug({ count: items.length }, 'inventory.findAll');
    return items;
  }

  async findBySku(sku: string): Promise<InventoryItem | null> {
    const item = await this.prisma.inventory.findUnique({ where: { sku } });
    this.logger.debug({ sku, found: Boolean(item) }, 'inventory.findBySku');
    return item;
  }

  async findByIds(ids: string[]): Promise<InventoryItem[]> {
    const items = await this.prisma.inventory.findMany({ where: { id: { in: ids } } });
    this.logger.debug({ requested: ids.length, found: items.length }, 'inventory.findByIds');
    return items;
  }

  async create(input: CreateInventoryItemInput): Promise<InventoryItem> {
    const item = await this.prisma.inventory.create({ data: input });
    this.logger.debug({ inventoryId: item.id, sku: item.sku }, 'inventory.create');
    return item;
  }

  async decrementStock(id: string, quantity: number): Promise<boolean> {
    const item = await this.prisma.inventory.findUnique({ where: { id } });
    if (!item || item.stockQuantity < quantity) {
      this.logger.debug(
        { inventoryId: id, quantity, decremented: false },
        'inventory.decrementStock',
      );
      return false;
    }
    await this.prisma.inventory.update({
      where: { id },
      data: { stockQuantity: item.stockQuantity - quantity },
    });
    this.logger.debug({ inventoryId: id, quantity, decremented: true }, 'inventory.decrementStock');
    return true;
  }
}
