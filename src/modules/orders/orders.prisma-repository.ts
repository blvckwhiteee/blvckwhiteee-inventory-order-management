import type { Prisma } from '@prisma/client';
import type { PrismaUnitOfWork } from '../../db/prisma-unit-of-work';
import type { AppLogger } from '../../utils/logger';
import type { CreateOrderInput, IOrdersRepository, Order } from './orders.types';

const orderInclude = {
  items: { include: { inventory: true } },
} satisfies Prisma.OrderInclude;

type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

const toOrder = (row: OrderRow): Order => ({
  id: row.id,
  userId: row.userId,
  idempotencyKey: row.idempotencyKey,
  requestHash: row.requestHash,
  status: row.status,
  createdAt: row.createdAt,
  items: row.items.map((item) => ({
    id: item.id,
    inventoryId: item.inventoryId,
    sku: item.inventory.sku,
    name: item.inventory.name,
    quantity: item.quantity,
  })),
});

export class PrismaOrdersRepository implements IOrdersRepository {
  constructor(
    private readonly unitOfWork: PrismaUnitOfWork,
    private readonly logger: AppLogger,
  ) {}

  async findById(id: string): Promise<Order | null> {
    const row = await this.unitOfWork.client.order.findUnique({
      where: { id },
      include: orderInclude,
    });
    this.logger.debug({ orderId: id, found: Boolean(row) }, 'orders.findById');
    return row ? toOrder(row) : null;
  }

  async findByIdempotencyKey(userId: string, idempotencyKey: string): Promise<Order | null> {
    const row = await this.unitOfWork.client.order.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      include: orderInclude,
    });
    this.logger.debug({ found: Boolean(row) }, 'orders.findByIdempotencyKey');
    return row ? toOrder(row) : null;
  }

  async findAll(userId: string): Promise<Order[]> {
    // Single query with nested include: no per-order lookups (N+1).
    const rows = await this.unitOfWork.client.order.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: orderInclude,
    });
    this.logger.debug({ count: rows.length }, 'orders.findAll');
    return rows.map(toOrder);
  }

  async create(input: CreateOrderInput): Promise<Order> {
    const row = await this.unitOfWork.client.order.create({
      data: {
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        items: { create: input.items },
      },
      include: orderInclude,
    });
    this.logger.debug({ orderId: row.id, itemCount: row.items.length }, 'orders.create');
    return toOrder(row);
  }

  async markCancelled(id: string): Promise<boolean> {
    // The status condition is re-checked under the row lock, so of two concurrent
    // cancellations only one matches; the other sees CANCELLED and gets count 0.
    const { count } = await this.unitOfWork.client.order.updateMany({
      where: { id, status: 'CREATED' },
      data: { status: 'CANCELLED' },
    });
    this.logger.debug({ orderId: id, cancelled: count === 1 }, 'orders.markCancelled');
    return count === 1;
  }
}
