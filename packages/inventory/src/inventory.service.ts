import { InventoryError } from './errors';
import type {
  AccessPolicy,
  InventoryDependencies,
  InventoryLogger,
  InventoryRepository,
  TransactionManager,
} from './ports';
import { assertUniqueInventoryIds } from './stock-reservation';
import type {
  CatalogPage,
  CatalogQuery,
  CreateInventoryItemInput,
  IInventoryService,
  InventoryItem,
  StockReservation,
} from './types';

export const CATALOG_PAGE_LIMIT = { default: 50, max: 100 } as const;

const pageSize = (limit: number): number =>
  Math.min(Math.max(Math.trunc(limit), 1), CATALOG_PAGE_LIMIT.max);

export class InventoryService implements IInventoryService {
  constructor(
    private readonly repository: InventoryRepository,
    private readonly transactions: TransactionManager,
    private readonly access: AccessPolicy,
    private readonly logger: InventoryLogger,
  ) {}

  async listCatalog({
    limit = CATALOG_PAGE_LIMIT.default,
    after,
  }: CatalogQuery = {}): Promise<CatalogPage> {
    const size = pageSize(limit);
    const rows = await this.repository.findPage({ after, limit: size + 1 });
    const items = rows.slice(0, size);
    const nextCursor = rows.length > size ? items[items.length - 1].sku : null;
    return { items, nextCursor };
  }

  async create(input: CreateInventoryItemInput): Promise<InventoryItem> {
    await this.access.requireRole('STAFF');
    if (await this.repository.findBySku(input.sku)) {
      throw new InventoryError('SKU_ALREADY_EXISTS', `SKU "${input.sku}" already exists`);
    }
    const item = await this.repository.create(input);
    this.logger.info({ inventoryId: item.id }, 'inventory item created');
    return item;
  }

  async reserveStock(items: StockReservation[]): Promise<void> {
    assertUniqueInventoryIds(items);
    return this.transactions.run(() => this.reserveStockInTransaction(items));
  }

  private async reserveStockInTransaction(items: StockReservation[]): Promise<void> {
    const decremented = new Set(await this.repository.decrementStock(items));
    if (decremented.size === items.length) {
      this.logger.info({ itemCount: items.length }, 'stock reserved');
      return;
    }

    const failedIds = items.map((item) => item.inventoryId).filter((id) => !decremented.has(id));
    const existing = await this.repository.findByIds(failedIds);
    const missing = failedIds.filter((id) => !existing.some((item) => item.id === id));
    if (missing.length > 0) {
      throw new InventoryError(
        'INVENTORY_NOT_FOUND',
        `Inventory items not found: ${missing.join(', ')}`,
      );
    }
    throw new InventoryError(
      'INSUFFICIENT_STOCK',
      `Insufficient stock for inventory items: ${failedIds.join(', ')}`,
    );
  }

  async restock(id: string, quantity: number): Promise<InventoryItem> {
    await this.access.requireRole('STAFF');
    const [updatedId] = await this.repository.incrementStock([{ inventoryId: id, quantity }]);
    if (!updatedId) {
      throw new InventoryError('INVENTORY_NOT_FOUND', `Inventory item ${id} not found`);
    }
    const [item] = await this.repository.findByIds([id]);
    this.logger.info({ inventoryId: id, quantity }, 'inventory item restocked');
    return item;
  }

  async releaseStock(items: StockReservation[]): Promise<void> {
    assertUniqueInventoryIds(items);
    return this.transactions.run(async () => {
      const released = await this.repository.incrementStock(items);
      if (released.length !== items.length) {
        throw new InventoryError('STOCK_RELEASE_FAILED', 'Failed to return stock for every item');
      }
      this.logger.info({ itemCount: items.length }, 'stock released');
    });
  }
}

export const createInventoryService = ({
  repository,
  transactions,
  access,
  logger,
}: InventoryDependencies): InventoryService =>
  new InventoryService(repository, transactions, access, logger);
