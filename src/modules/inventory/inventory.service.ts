import type { ITransactionManager } from '../../db/transaction';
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
    private readonly transactions: ITransactionManager,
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
   * Atomic on its own: opens a transaction, or joins the caller's one
   * (OrdersService.createOrder). An AppError rolls back every decrement.
   */
  reserveStock(items: StockReservation[]): Promise<void> {
    return this.transactions.run(() => this.reserveStockInTransaction(items));
  }

  private async reserveStockInTransaction(items: StockReservation[]): Promise<void> {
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
