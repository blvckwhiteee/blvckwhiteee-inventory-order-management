import { InventoryError, type InventoryErrorCode } from '@iom/inventory';
import { AppError } from '../../utils/AppError';

export const INVENTORY_ERROR_HTTP: Record<
  InventoryErrorCode,
  { statusCode: number; code: string }
> = {
  INVENTORY_NOT_FOUND: { statusCode: 404, code: 'INVENTORY_NOT_FOUND' },
  INSUFFICIENT_STOCK: { statusCode: 409, code: 'INSUFFICIENT_STOCK' },
  SKU_ALREADY_EXISTS: { statusCode: 409, code: 'SKU_ALREADY_EXISTS' },
  DUPLICATE_INVENTORY_ID: { statusCode: 400, code: 'VALIDATION_ERROR' },
  STOCK_RELEASE_FAILED: { statusCode: 500, code: 'STOCK_RELEASE_FAILED' },
};

export const toAppError = (error: unknown): unknown => {
  if (!(error instanceof InventoryError)) {
    return error;
  }
  const { statusCode, code } = INVENTORY_ERROR_HTTP[error.code];
  return new AppError(statusCode, error.message, code);
};
