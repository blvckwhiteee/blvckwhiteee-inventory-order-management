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

  /** Captures the current state and returns a function that restores it. */
  snapshot(): () => void {
    const inventory = [...this.inventory.values()].map((item) => ({ ...item }));
    const orders = [...this.orders.values()].map((order) => structuredClone(order));
    return () => {
      this.inventory.clear();
      inventory.forEach((item) => this.inventory.set(item.id, item));
      this.orders.clear();
      orders.forEach((order) => this.orders.set(order.id, order));
    };
  }
}
