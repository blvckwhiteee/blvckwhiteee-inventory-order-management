import { AppError } from '../../utils/AppError';
import type { StockReservation } from './inventory.types';

/**
 * Validation rule of the StockReservation contract, shared by InventoryService
 * and its callers (OrdersService) without depending on the service class.
 * 400 VALIDATION_ERROR when the same inventoryId appears more than once.
 */
export const assertUniqueInventoryIds = (items: StockReservation[]): void => {
  const ids = items.map((item) => item.inventoryId);
  if (new Set(ids).size !== ids.length) {
    throw new AppError(400, 'Each inventoryId may appear only once', 'VALIDATION_ERROR');
  }
};
