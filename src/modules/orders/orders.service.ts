import type { ITransactionManager } from '../../db/transaction';
import type { IInventoryService, StockReservation } from '../inventory/inventory.types';
import { AppError } from '../../utils/AppError';
import { requireUserId } from '../../utils/context';
import type { AppLogger } from '../../utils/logger';
import type { CreateOrderResult, IOrdersRepository, Order } from './orders.types';

export class OrdersService {
  constructor(
    private readonly ordersRepository: IOrdersRepository,
    private readonly inventoryService: IInventoryService,
    private readonly transactions: ITransactionManager,
    private readonly logger: AppLogger,
  ) {}

  async createOrder(idempotencyKey: string, items: StockReservation[]): Promise<CreateOrderResult> {
    const userId = requireUserId();
    const ids = items.map((item) => item.inventoryId);
    if (new Set(ids).size !== ids.length) {
      throw new AppError(400, 'Each inventoryId may appear only once', 'VALIDATION_ERROR');
    }

    // Idempotency check, stock decrement and order insert commit or roll back together.
    const result = await this.transactions.run(async (): Promise<CreateOrderResult> => {
      const existing = await this.ordersRepository.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        return { order: this.assertOwner(existing, userId), replayed: true };
      }

      await this.inventoryService.reserveStock(items);
      const order = await this.ordersRepository.create({ userId, idempotencyKey, items });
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
    const userId = requireUserId();
    const order = await this.ordersRepository.findById(id);
    if (!order || order.userId !== userId) {
      throw new AppError(404, `Order ${id} not found`, 'ORDER_NOT_FOUND');
    }
    return order;
  }

  private assertOwner(order: Order, userId: string): Order {
    if (order.userId !== userId) {
      throw new AppError(
        409,
        'Idempotency-Key is already used by another request',
        'IDEMPOTENCY_KEY_CONFLICT',
      );
    }
    this.logger.info({ orderId: order.id }, 'idempotent replay of existing order');
    return order;
  }
}
