import { AppError } from '../../utils/AppError';
import type { AppLogger } from '../../utils/logger';
import type {
  CreateInventoryItemInput,
  IInventoryRepository,
  IInventoryService,
  InventoryItem,
  StockReservation,
} from './inventory.types';

export class InventoryService implements IInventoryService {
  constructor(
    private readonly inventoryRepository: IInventoryRepository,
    private readonly logger: AppLogger,
  ) {}

  list(): Promise<InventoryItem[]> {
    return this.inventoryRepository.findAll();
  }

  async create(input: CreateInventoryItemInput): Promise<InventoryItem> {
    if (await this.inventoryRepository.findBySku(input.sku)) {
      throw new AppError(409, `SKU "${input.sku}" already exists`, 'SKU_ALREADY_EXISTS');
    }
    const item = await this.inventoryRepository.create(input);
    this.logger.info({ inventoryId: item.id }, 'inventory item created');
    return item;
  }

  /**
   * Must run inside the caller's transaction: an AppError thrown here rolls
   * back every decrement made before it.
   */
  async reserveStock(items: StockReservation[]): Promise<void> {
    const ids = items.map((item) => item.inventoryId);
    const found = await this.inventoryRepository.findByIds(ids);
    const missing = ids.filter((id) => !found.some((item) => item.id === id));
    if (missing.length > 0) {
      throw new AppError(
        404,
        `Inventory items not found: ${missing.join(', ')}`,
        'INVENTORY_NOT_FOUND',
      );
    }

    // A stable lock order prevents deadlocks between concurrent orders.
    const ordered = [...items].sort((a, b) => a.inventoryId.localeCompare(b.inventoryId));
    for (const item of ordered) {
      const decremented = await this.inventoryRepository.decrementStock(
        item.inventoryId,
        item.quantity,
      );
      if (!decremented) {
        throw new AppError(
          409,
          `Insufficient stock for inventory item ${item.inventoryId}`,
          'INSUFFICIENT_STOCK',
        );
      }
    }
    this.logger.info({ itemCount: items.length }, 'stock reserved');
  }
}
