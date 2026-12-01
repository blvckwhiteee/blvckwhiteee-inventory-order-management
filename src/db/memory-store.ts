import type { InventoryItem } from '../modules/inventory/inventory.types';
import type { OrderStatus } from '../modules/orders/orders.types';
import { DEMO_INVENTORY, DEMO_USER } from './demo-data';

export interface OrderRecord {
  id: string;
  userId: string;
  idempotencyKey: string;
  /** sha256 of the normalized request items (see requestFingerprint). */
  requestHash: string;
  status: OrderStatus;
  createdAt: Date;
  items: { id: string; inventoryId: string; quantity: number }[];
}

/** Static in-memory data shared by the prototype repositories. */
export class InMemoryStore {
  readonly inventory = new Map<string, InventoryItem>();
  readonly orders = new Map<string, OrderRecord>();
  /** Known user ids: plays the role of the Order.userId foreign key. */
  readonly users = new Set<string>();

  /** Store pre-filled with the static demo inventory (no database needed). */
  static withDemoData(): InMemoryStore {
    const store = new InMemoryStore();
    store.users.add(DEMO_USER.id);
    DEMO_INVENTORY.forEach((item) => store.inventory.set(item.id, { ...item }));
    return store;
  }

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
