import { createHash } from 'node:crypto';
import type { ITransactionManager } from '../../db/transaction';
import { assertUniqueInventoryIds } from '../inventory/stock-reservation';
import type { IInventoryService, StockReservation } from '../inventory/inventory.types';
import { AppError } from '../../utils/AppError';
import { requireUserId } from '../../utils/context';
import type { AppLogger } from '../../utils/logger';
import type { CreateOrderResult, IOrdersRepository, Order } from './orders.types';

/** requestHash value backfilled by migration 20261201150200 for pre-existing orders. */
export const LEGACY_NO_FINGERPRINT = '';

/** Order-independent fingerprint of the request body used for idempotent replays. */
export const requestFingerprint = (items: StockReservation[]): string => {
  const normalized = [...items]
    .sort((a, b) => a.inventoryId.localeCompare(b.inventoryId))
    .map((item) => [item.inventoryId, item.quantity]);
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
};

export class OrdersService {
  constructor(
    private readonly ordersRepository: IOrdersRepository,
    private readonly inventoryService: IInventoryService,
    private readonly transactions: ITransactionManager,
    private readonly logger: AppLogger,
  ) {}

  async createOrder(idempotencyKey: string, items: StockReservation[]): Promise<CreateOrderResult> {
    const userId = requireUserId();
    // Also checked here, before the Idempotency-Key lookup (check order in docs/api.md):
    // an invalid body must get 400, never a 200/422 replay for its key.
    assertUniqueInventoryIds(items);
    const requestHash = requestFingerprint(items);

    // Idempotency check, stock decrement and order insert commit or roll back together.
    const result = await this.transactions.run(async (): Promise<CreateOrderResult> => {
      // Keys are scoped per user: another user's key never matches or leaks.
      const existing = await this.ordersRepository.findByIdempotencyKey(userId, idempotencyKey);
      if (existing) {
        // Orders created before the requestHash migration have '' (no fingerprint):
        // they keep the old contract and are replayed as is.
        const hasFingerprint = existing.requestHash !== LEGACY_NO_FINGERPRINT;
        if (hasFingerprint && existing.requestHash !== requestHash) {
          throw new AppError(
            422,
            'Idempotency-Key was already used with a different request body',
            'IDEMPOTENCY_KEY_REUSED',
          );
        }
        this.logger.info({ orderId: existing.id }, 'idempotent replay of existing order');
        return { order: existing, replayed: true };
      }

      await this.inventoryService.reserveStock(items);
      const order = await this.ordersRepository.create({
        userId,
        idempotencyKey,
        requestHash,
        items,
      });
      return { order, replayed: false };
    });

    if (!result.replayed) {
      this.logger.info({ orderId: result.order.id, itemCount: items.length }, 'order created');
    }
    return result;
  }

  list(): Promise<Order[]> {
    return this.ordersRepository.findAll(requireUserId());
  }

  async getById(id: string): Promise<Order> {
    return this.findOwnOrder(id, requireUserId());
  }

  /**
   * Cancels the initiator's own order and returns its stock: status change and
   * stock return commit or roll back together. A second cancellation (also a
   * concurrent one) gets 409 and returns nothing.
   */
  async cancelOrder(id: string): Promise<Order> {
    const userId = requireUserId();
    const order = await this.transactions.run(async () => {
      const existing = await this.findOwnOrder(id, userId);
      if (!(await this.ordersRepository.markCancelled(id))) {
        throw new AppError(409, `Order ${id} is already cancelled`, 'ORDER_ALREADY_CANCELLED');
      }
      await this.inventoryService.releaseStock(
        existing.items.map(({ inventoryId, quantity }) => ({ inventoryId, quantity })),
      );
      return { ...existing, status: 'CANCELLED' as const };
    });
    this.logger.info({ orderId: id, itemCount: order.items.length }, 'order cancelled');
    return order;
  }

  /** Another user's order is reported as missing (404), never as forbidden. */
  private async findOwnOrder(id: string, userId: string): Promise<Order> {
    const order = await this.ordersRepository.findById(id);
    if (!order || order.userId !== userId) {
      throw new AppError(404, `Order ${id} not found`, 'ORDER_NOT_FOUND');
    }
    return order;
  }
}
