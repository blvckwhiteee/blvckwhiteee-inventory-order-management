import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ITransactionManager } from '../../src/db/transaction';
import type { IInventoryService } from '../../src/modules/inventory/inventory.types';
import {
  LEGACY_NO_FINGERPRINT,
  OrdersService,
  requestFingerprint,
} from '../../src/modules/orders/orders.service';
import type { IOrdersRepository, Order } from '../../src/modules/orders/orders.types';
import { AppError } from '../../src/utils/AppError';
import { contextStorage } from '../../src/utils/context';
import { createLogger } from '../../src/utils/logger';

/**
 * Unit tests for OrdersService: repositories, InventoryService and the
 * transaction manager are test doubles, so only the service's own business
 * rules are exercised (no HTTP, no database).
 */

const USER = 'user-1';
const OTHER_USER = 'user-2';
const ITEMS = [
  { inventoryId: 'inv-a', quantity: 2 },
  { inventoryId: 'inv-b', quantity: 1 },
];

const makeOrder = (overrides: Partial<Order> = {}): Order => ({
  id: 'order-1',
  userId: USER,
  idempotencyKey: 'key-0001',
  requestHash: requestFingerprint(ITEMS),
  status: 'CREATED',
  createdAt: new Date('2026-12-08T10:00:00Z'),
  items: [
    { id: 'item-1', inventoryId: 'inv-a', sku: 'A', name: 'A', quantity: 2 },
    { id: 'item-2', inventoryId: 'inv-b', sku: 'B', name: 'B', quantity: 1 },
  ],
  ...overrides,
});

const asUser = <T>(userId: string | undefined, fn: () => Promise<T>): Promise<T> =>
  contextStorage.run({ traceId: 'trace-unit', userId }, fn);

describe('OrdersService (unit)', () => {
  let repository: { [K in keyof IOrdersRepository]: ReturnType<typeof vi.fn> };
  let inventory: { [K in keyof IInventoryService]: ReturnType<typeof vi.fn> };
  let transactions: ITransactionManager;
  let service: OrdersService;

  beforeEach(() => {
    repository = {
      findById: vi.fn(),
      findByIdempotencyKey: vi.fn(),
      findAll: vi.fn(),
      create: vi.fn(),
      markCancelled: vi.fn(),
    };
    inventory = { reserveStock: vi.fn(), releaseStock: vi.fn() };
    transactions = { run: (work) => work() };
    vi.spyOn(transactions, 'run');
    service = new OrdersService(
      repository as unknown as IOrdersRepository,
      inventory as unknown as IInventoryService,
      transactions,
      createLogger({ level: 'silent' }),
    );
  });

  describe('requestFingerprint', () => {
    it('returns a sha256 hex digest', () => {
      expect(requestFingerprint(ITEMS)).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('createOrder', () => {
    it('requires the initiator in the request context', async () => {
      await expect(
        asUser(undefined, () => service.createOrder('key-0001', ITEMS)),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
      expect(transactions.run).not.toHaveBeenCalled();
    });

    it('rejects duplicated inventory items before the idempotency lookup', async () => {
      const duplicated = [ITEMS[0], ITEMS[0]];

      await expect(
        asUser(USER, () => service.createOrder('key-0001', duplicated)),
      ).rejects.toMatchObject({
        statusCode: 400,
      });
      expect(repository.findByIdempotencyKey).not.toHaveBeenCalled();
    });

    it('reserves stock and creates a new order inside one transaction', async () => {
      repository.findByIdempotencyKey.mockResolvedValue(null);
      repository.create.mockResolvedValue(makeOrder());

      const result = await asUser(USER, () => service.createOrder('key-0001', ITEMS));

      expect(transactions.run).toHaveBeenCalledTimes(1);
      expect(repository.findByIdempotencyKey).toHaveBeenCalledWith(USER, 'key-0001');
      expect(inventory.reserveStock).toHaveBeenCalled();
      expect(repository.create).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('replays an existing order with the same request body without reserving again', async () => {
      const existing = makeOrder();
      repository.findByIdempotencyKey.mockResolvedValue(existing);

      const result = await asUser(USER, () => service.createOrder('key-0001', ITEMS));

      expect(result).toEqual({ order: existing, replayed: true });
      expect(inventory.reserveStock).not.toHaveBeenCalled();
      expect(repository.create).not.toHaveBeenCalled();
    });

    it('replays a pre-migration order that has no fingerprint, whatever the body', async () => {
      const legacy = makeOrder({ requestHash: LEGACY_NO_FINGERPRINT });
      repository.findByIdempotencyKey.mockResolvedValue(legacy);

      const result = await asUser(USER, () =>
        service.createOrder('key-0001', [{ inventoryId: 'inv-a', quantity: 99 }]),
      );

      expect(result).toEqual({ order: legacy, replayed: true });
    });

    it('rejects the same key with a different request body', async () => {
      repository.findByIdempotencyKey.mockResolvedValue(makeOrder());

      await expect(
        asUser(USER, () =>
          service.createOrder('key-0001', [{ inventoryId: 'inv-a', quantity: 5 }]),
        ),
      ).rejects.toBeInstanceOf(AppError);
      expect(inventory.reserveStock).not.toHaveBeenCalled();
    });
  });

  describe('list and getById', () => {
    it('lists the orders of the initiator only', async () => {
      repository.findAll.mockResolvedValue([makeOrder()]);

      const orders = await asUser(USER, () => service.list());

      expect(repository.findAll).toHaveBeenCalledWith(USER);
      expect(orders).toHaveLength(1);
    });

    it('returns an own order', async () => {
      const order = makeOrder();
      repository.findById.mockResolvedValue(order);

      await expect(asUser(USER, () => service.getById('order-1'))).resolves.toBe(order);
    });

    it.each([
      ['a missing order', null],
      ["another user's order", makeOrder({ userId: OTHER_USER })],
    ])('reports %s as 404 ORDER_NOT_FOUND', async (_case, found) => {
      repository.findById.mockResolvedValue(found);

      await expect(asUser(USER, () => service.getById('order-1'))).rejects.toMatchObject({
        statusCode: 404,
        code: 'ORDER_NOT_FOUND',
      });
    });
  });

  describe('cancelOrder', () => {
    it('cancels an own order and releases its stock', async () => {
      repository.findById.mockResolvedValue(makeOrder());
      repository.markCancelled.mockResolvedValue(true);

      const result = await asUser(USER, () => service.cancelOrder('order-1'));

      expect(repository.markCancelled).toHaveBeenCalledWith('order-1');
      expect(inventory.releaseStock).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('rejects a second cancellation with 409 and releases nothing', async () => {
      repository.findById.mockResolvedValue(makeOrder({ status: 'CANCELLED' }));
      repository.markCancelled.mockResolvedValue(false);

      await expect(asUser(USER, () => service.cancelOrder('order-1'))).rejects.toMatchObject({
        statusCode: 409,
        code: 'ORDER_ALREADY_CANCELLED',
      });
      expect(inventory.releaseStock).not.toHaveBeenCalled();
    });

    it("does not cancel another user's order", async () => {
      repository.findById.mockResolvedValue(makeOrder({ userId: OTHER_USER }));

      await expect(asUser(USER, () => service.cancelOrder('order-1'))).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(repository.markCancelled).not.toHaveBeenCalled();
    });
  });
});
