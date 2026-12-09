export { INVENTORY_ERROR_CODES, InventoryError, type InventoryErrorCode } from './errors';
export { InventoryService, createInventoryService } from './inventory.service';
export type {
  AccessPolicy,
  InventoryDependencies,
  InventoryLogger,
  InventoryRepository,
  InventoryRole,
  LogFields,
  TransactionManager,
} from './ports';
export { assertUniqueInventoryIds } from './stock-reservation';
export type {
  CreateInventoryItemInput,
  IInventoryService,
  InventoryItem,
  StockReservation,
} from './types';
