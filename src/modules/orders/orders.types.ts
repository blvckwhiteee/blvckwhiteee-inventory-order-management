import type { StockReservation } from '../inventory/inventory.types';

export type OrderStatus = 'CREATED' | 'CANCELLED';

export interface OrderItem {
  id: string;
  inventoryId: string;
  sku: string;
  name: string;
  quantity: number;
}

export interface Order {
  id: string;
  userId: string;
  idempotencyKey: string;
  /** sha256 of the normalized request items (see requestFingerprint). */
  requestHash: string;
  status: OrderStatus;
  createdAt: Date;
  items: OrderItem[];
}

export interface CreateOrderInput {
  userId: string;
  idempotencyKey: string;
  /** sha256 of the normalized request items (see requestFingerprint). */
  requestHash: string;
  items: StockReservation[];
}

export interface CreateOrderResult {
  order: Order;
  /** True when the order already existed for this Idempotency-Key. */
  replayed: boolean;
}

export interface IOrdersRepository {
  findById(id: string): Promise<Order | null>;
  /** Idempotency keys are unique per user. */
  findByIdempotencyKey(userId: string, idempotencyKey: string): Promise<Order | null>;
  findAll(userId: string): Promise<Order[]>;
  create(input: CreateOrderInput): Promise<Order>;
  /**
   * Atomic CREATED -> CANCELLED transition; false when the order is no longer
   * CREATED (already cancelled, e.g. by a concurrent request).
   */
  markCancelled(id: string): Promise<boolean>;
}
