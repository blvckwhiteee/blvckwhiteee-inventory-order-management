import type { ITransactionManager } from '../../db/transaction';
import { AppError } from '../../utils/AppError';
import type { IAccessService } from '../users/users.types';
import type { AppLogger } from '../../utils/logger';
import type {
  CreateInventoryItemInput,
  IInventoryRepository,
  IInventoryService,
  InventoryItem,
  StockReservation,
} from './inventory.types';
import { assertUniqueInventoryIds } from './stock-reservation';

export class InventoryService implements IInventoryService {
  constructor(
    private readonly inventoryRepository: IInventoryRepository,
    private readonly transactions: ITransactionManager,
    private readonly access: IAccessService,
    private readonly logger: AppLogger,
  ) {}

  list(): Promise<InventoryItem[]> {
    return this.inventoryRepository.findAll();
  }

  /** Catalog changes are a STAFF-only business operation. */
  async create(input: CreateInventoryItemInput): Promise<InventoryItem> {
    await this.access.requireRole('STAFF');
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
  async reserveStock(items: StockReservation[]): Promise<void> {
    // The batched UPDATE decrements each row once, so duplicates would be
    // reported as a confusing 409; reject them before opening a transaction.
    assertUniqueInventoryIds(items);
    return this.transactions.run(() => this.reserveStockInTransaction(items));
  }

  private async reserveStockInTransaction(items: StockReservation[]): Promise<void> {
    // Happy path: one statement for all items, regardless of the item count.
    const decremented = new Set(await this.inventoryRepository.decrementStock(items));
    if (decremented.size === items.length) {
      this.logger.info({ itemCount: items.length }, 'stock reserved');
      return;
    }

    // Failure path: one lookup to tell a missing item (404) from a short one (409).
    const failedIds = items.map((item) => item.inventoryId).filter((id) => !decremented.has(id));
    const existing = await this.inventoryRepository.findByIds(failedIds);
    const missing = failedIds.filter((id) => !existing.some((item) => item.id === id));
    if (missing.length > 0) {
      throw new AppError(
        404,
        `Inventory items not found: ${missing.join(', ')}`,
        'INVENTORY_NOT_FOUND',
      );
    }
    throw new AppError(
      409,
      `Insufficient stock for inventory items: ${failedIds.join(', ')}`,
      'INSUFFICIENT_STOCK',
    );
  }
}
