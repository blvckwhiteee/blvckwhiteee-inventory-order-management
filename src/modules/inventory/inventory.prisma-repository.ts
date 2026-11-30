import type { PrismaUnitOfWork } from '../../db/prisma-unit-of-work';
import type { AppLogger } from '../../utils/logger';
import type {
  CreateInventoryItemInput,
  IInventoryRepository,
  InventoryItem,
} from './inventory.types';

export class PrismaInventoryRepository implements IInventoryRepository {
  constructor(
    private readonly unitOfWork: PrismaUnitOfWork,
    private readonly logger: AppLogger,
  ) {}

  async findAll(): Promise<InventoryItem[]> {
    const items = await this.unitOfWork.client.inventory.findMany({ orderBy: { sku: 'asc' } });
    this.logger.debug({ count: items.length }, 'inventory.findAll');
    return items;
  }

  async findBySku(sku: string): Promise<InventoryItem | null> {
    const item = await this.unitOfWork.client.inventory.findUnique({ where: { sku } });
    this.logger.debug({ sku, found: Boolean(item) }, 'inventory.findBySku');
    return item;
  }

  async findByIds(ids: string[]): Promise<InventoryItem[]> {
    const items = await this.unitOfWork.client.inventory.findMany({ where: { id: { in: ids } } });
    this.logger.debug({ requested: ids.length, found: items.length }, 'inventory.findByIds');
    return items;
  }

  async create(input: CreateInventoryItemInput): Promise<InventoryItem> {
    const item = await this.unitOfWork.client.inventory.create({ data: input });
    this.logger.debug({ inventoryId: item.id, sku: item.sku }, 'inventory.create');
    return item;
  }

  /**
   * Atomic check-and-decrement in a single UPDATE: the row lock taken by
   * PostgreSQL prevents overselling between concurrent transactions.
   */
  async decrementStock(id: string, quantity: number): Promise<boolean> {
    const { count } = await this.unitOfWork.client.inventory.updateMany({
      where: { id, stockQuantity: { gte: quantity } },
      data: { stockQuantity: { decrement: quantity } },
    });
    const decremented = count === 1;
    this.logger.debug({ inventoryId: id, quantity, decremented }, 'inventory.decrementStock');
    return decremented;
  }
}
