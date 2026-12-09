export const INVENTORY_ERROR_CODES = [
  'INVENTORY_NOT_FOUND',
  'INSUFFICIENT_STOCK',
  'SKU_ALREADY_EXISTS',
  'DUPLICATE_INVENTORY_ID',
  'STOCK_RELEASE_FAILED',
] as const;

export type InventoryErrorCode = (typeof INVENTORY_ERROR_CODES)[number];

export class InventoryError extends Error {
  override readonly name = 'InventoryError';

  constructor(
    readonly code: InventoryErrorCode,
    message: string,
  ) {
    super(message);
  }
}
