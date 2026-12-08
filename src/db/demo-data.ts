import type { InventoryItem } from '../modules/inventory/inventory.types';
import type { UserRole } from '../modules/users/users.types';

/**
 * Static demo data with fixed ids, shared by the in-memory mode
 * (`npm run start:memory`) and the PostgreSQL seed (`npm run db:seed`),
 * so the README curl examples work in both modes.
 */
/** Customer: places and cancels orders. */
export const DEMO_USER: { id: string; email: string; role: UserRole } = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'demo@example.com',
  role: 'CUSTOMER',
};

/** Warehouse staff: creates and restocks inventory items. */
export const DEMO_STAFF: { id: string; email: string; role: UserRole } = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'staff@example.com',
  role: 'STAFF',
};

export const DEMO_INVENTORY: readonly InventoryItem[] = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    sku: 'BOLT-M8',
    name: 'Bolt M8',
    stockQuantity: 100,
  },
  { id: '10000000-0000-4000-8000-000000000002', sku: 'NUT-M8', name: 'Nut M8', stockQuantity: 50 },
  {
    id: '10000000-0000-4000-8000-000000000003',
    sku: 'WASHER-8',
    name: 'Washer 8 mm',
    stockQuantity: 2,
  },
];
