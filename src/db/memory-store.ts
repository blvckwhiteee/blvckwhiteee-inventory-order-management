import type { InventoryItem } from '../modules/inventory/inventory.types';
import type { OrderStatus } from '../modules/orders/orders.types';
import type { UserRole } from '../modules/users/users.types';
import { DEMO_INVENTORY, DEMO_STAFF, DEMO_USER } from './demo-data';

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
  /** Known users and their roles: the User table (and the Order.userId foreign key). */
  readonly users = new Map<string, UserRole>();

  /** Store pre-filled with the static demo inventory (no database needed). */
  static withDemoData(): InMemoryStore {
    const store = new InMemoryStore();
    [DEMO_USER, DEMO_STAFF].forEach((user) => store.users.set(user.id, user.role));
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
