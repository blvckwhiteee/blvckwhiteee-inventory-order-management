import { randomUUID } from 'node:crypto';
import type { InMemoryStore, OrderRecord } from '../../db/memory-store';
import { AppError } from '../../utils/AppError';
import type { AppLogger } from '../../utils/logger';
import type { CreateOrderInput, IOrdersRepository, Order } from './orders.types';

export class InMemoryOrdersRepository implements IOrdersRepository {
  constructor(
    private readonly store: InMemoryStore,
    private readonly logger: AppLogger,
  ) {}

  async findById(id: string): Promise<Order | null> {
    const record = this.store.orders.get(id);
    this.logger.debug({ orderId: id, found: Boolean(record) }, 'orders.findById');
    return record ? this.toOrder(record) : null;
  }

  async findByIdempotencyKey(userId: string, idempotencyKey: string): Promise<Order | null> {
    const record = [...this.store.orders.values()].find(
      (candidate) => candidate.userId === userId && candidate.idempotencyKey === idempotencyKey,
    );
    this.logger.debug({ found: Boolean(record) }, 'orders.findByIdempotencyKey');
    return record ? this.toOrder(record) : null;
  }

  async findAll(userId: string): Promise<Order[]> {
    const orders = [...this.store.orders.values()]
      .filter((record) => record.userId === userId)
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
      .map((record) => this.toOrder(record));
    this.logger.debug({ count: orders.length }, 'orders.findAll');
    return orders;
  }

  async create(input: CreateOrderInput): Promise<Order> {
    // Same contract as the Order_userId_fkey violation in PostgreSQL.
    if (!this.store.users.has(input.userId)) {
      throw new AppError(404, 'User not found', 'USER_NOT_FOUND');
    }
    const record: OrderRecord = {
      id: randomUUID(),
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      status: 'CREATED',
      createdAt: new Date(),
      items: input.items.map((item) => ({ id: randomUUID(), ...item })),
    };
    this.store.orders.set(record.id, record);
    this.logger.debug({ orderId: record.id, itemCount: record.items.length }, 'orders.create');
    return this.toOrder(record);
  }

  async markCancelled(id: string): Promise<boolean> {
    const record = this.store.orders.get(id);
    const cancelled = record?.status === 'CREATED';
    if (record && cancelled) {
      record.status = 'CANCELLED';
    }
    this.logger.debug({ orderId: id, cancelled }, 'orders.markCancelled');
    return cancelled;
  }

  private toOrder(record: OrderRecord): Order {
    return {
      ...record,
      items: record.items.map((item) => {
        const inventory = this.store.inventory.get(item.inventoryId);
        return { ...item, sku: inventory?.sku ?? '', name: inventory?.name ?? '' };
      }),
    };
  }
}
