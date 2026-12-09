import { InventoryError } from './errors';
import type { StockReservation } from './types';

export const assertUniqueInventoryIds = (items: StockReservation[]): void => {
  const ids = items.map((item) => item.inventoryId);
  if (new Set(ids).size !== ids.length) {
    throw new InventoryError('DUPLICATE_INVENTORY_ID', 'Each inventoryId may appear only once');
  }
};
