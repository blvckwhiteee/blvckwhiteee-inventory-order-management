import type { InventoryItem } from '../modules/inventory/inventory.types';

/**
 * Static demo data with fixed ids, shared by the in-memory mode
 * (`npm run start:memory`) and the PostgreSQL seed (`npm run db:seed`),
 * so the README curl examples work in both modes.
 */
export const DEMO_USER = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'demo@example.com',
} as const;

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
