import { Prisma } from '@prisma/client';
import type { PrismaUnitOfWork } from '../../db/prisma-unit-of-work';
import type { AppLogger } from '../../utils/logger';
import type {
  CatalogPageRequest,
  CreateInventoryItemInput,
  InventoryItem,
  InventoryRepository,
  StockReservation,
} from '@iom/inventory';

export class PrismaInventoryRepository implements InventoryRepository {
  constructor(
    private readonly unitOfWork: PrismaUnitOfWork,
    private readonly logger: AppLogger,
  ) {}

  async findPage({ after, limit }: CatalogPageRequest): Promise<InventoryItem[]> {
    const items = await this.unitOfWork.client.inventory.findMany({
      where: after === undefined ? undefined : { sku: { gt: after } },
      orderBy: { sku: 'asc' },
      take: limit,
    });
    this.logger.debug({ count: items.length, limit, after: after ?? null }, 'inventory.findPage');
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
   * Atomic check-and-decrement of all order items in ONE statement (no query
   * per item): `stockQuantity >= qty` is evaluated under the row lock, so
   * concurrent transactions cannot oversell.
   *
   * Sorting VALUES by id reduces, but does not rule out, deadlocks: in
   * `UPDATE ... FROM (VALUES ...)` the join plan, not the VALUES order, decides
   * the order in which rows are locked. A deadlock (40P01) is mapped by the
   * adapter to TransactionWriteConflict, and PrismaUnitOfWork retries the whole
   * transaction (up to 3 times).
   */
  async decrementStock(items: StockReservation[]): Promise<string[]> {
    const rows = await this.unitOfWork.client.$queryRaw<{ id: string }[]>`
      UPDATE "Inventory" AS i
      SET "stockQuantity" = i."stockQuantity" - v.quantity
      FROM (VALUES ${valuesOf(items)}) AS v(id, quantity)
      WHERE i.id = v.id AND i."stockQuantity" >= v.quantity
      RETURNING i.id`;

    const decremented = rows.map((row) => row.id);
    this.logger.debug(
      { requested: items.length, decremented: decremented.length },
      'inventory.decrementStock',
    );
    return decremented;
  }

  /** Same single-statement shape as decrementStock (restock, order cancellation). */
  async incrementStock(items: StockReservation[]): Promise<string[]> {
    const rows = await this.unitOfWork.client.$queryRaw<{ id: string }[]>`
      UPDATE "Inventory" AS i
      SET "stockQuantity" = i."stockQuantity" + v.quantity
      FROM (VALUES ${valuesOf(items)}) AS v(id, quantity)
      WHERE i.id = v.id
      RETURNING i.id`;

    const incremented = rows.map((row) => row.id);
    this.logger.debug(
      { requested: items.length, incremented: incremented.length },
      'inventory.incrementStock',
    );
    return incremented;
  }
}

/** `(id, qty), ...` rows sorted by id, passed as bound parameters. */
const valuesOf = (items: StockReservation[]) =>
  Prisma.join(
    [...items]
      .sort((a, b) => a.inventoryId.localeCompare(b.inventoryId))
      .map(({ inventoryId, quantity }) => Prisma.sql`(${inventoryId}::text, ${quantity}::int)`),
  );
