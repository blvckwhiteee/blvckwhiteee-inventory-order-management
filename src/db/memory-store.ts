import type { InventoryItem } from '../modules/inventory/inventory.types';
import type { OrderStatus } from '../modules/orders/orders.types';

export interface OrderRecord {
  id: string;
  userId: string;
  idempotencyKey: string;
  status: OrderStatus;
  createdAt: Date;
  items: { id: string; inventoryId: string; quantity: number }[];
}

/** Static in-memory data shared by the prototype repositories. */
export class InMemoryStore {
  readonly inventory = new Map<string, InventoryItem>();
  readonly orders = new Map<string, OrderRecord>();
}
