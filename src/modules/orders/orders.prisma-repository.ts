import type { Prisma, PrismaClient } from '@prisma/client';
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
    private readonly prisma: PrismaClient,
    private readonly logger: AppLogger,
  ) {}

  async findById(id: string): Promise<Order | null> {
    const row = await this.prisma.order.findUnique({ where: { id }, include: orderInclude });
    this.logger.debug({ orderId: id, found: Boolean(row) }, 'orders.findById');
    return row ? toOrder(row) : null;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<Order | null> {
    const row = await this.prisma.order.findUnique({
      where: { idempotencyKey },
      include: orderInclude,
    });
    this.logger.debug({ found: Boolean(row) }, 'orders.findByIdempotencyKey');
    return row ? toOrder(row) : null;
  }

  async findAll(userId: string): Promise<Order[]> {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    const rows = await Promise.all(
      orders.map(async (order) => ({
        ...order,
        items: await this.prisma.orderItem.findMany({
          where: { orderId: order.id },
          include: { inventory: true },
        }),
      })),
    );
    this.logger.debug({ count: rows.length }, 'orders.findAll');
    return rows.map(toOrder);
  }

  async create(input: CreateOrderInput): Promise<Order> {
    const row = await this.prisma.order.create({
      data: {
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
        items: { create: input.items },
      },
      include: orderInclude,
    });
    this.logger.debug({ orderId: row.id, itemCount: row.items.length }, 'orders.create');
    return toOrder(row);
  }
}
