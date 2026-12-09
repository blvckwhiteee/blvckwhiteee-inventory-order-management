import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_CODES, InventoryError } from '@iom/inventory';
import { INVENTORY_ERROR_HTTP, toAppError } from '../src/modules/inventory/inventory-errors';
import { AppError } from '../src/utils/AppError';

describe('InventoryError to HTTP mapping', () => {
  it.each([
    ['INVENTORY_NOT_FOUND', 404, 'INVENTORY_NOT_FOUND'],
    ['INSUFFICIENT_STOCK', 409, 'INSUFFICIENT_STOCK'],
    ['SKU_ALREADY_EXISTS', 409, 'SKU_ALREADY_EXISTS'],
    ['DUPLICATE_INVENTORY_ID', 400, 'VALIDATION_ERROR'],
    ['STOCK_RELEASE_FAILED', 500, 'STOCK_RELEASE_FAILED'],
  ] as const)('maps %s to %i %s and keeps the message', (code, statusCode, publicCode) => {
    const mapped = toAppError(new InventoryError(code, `message for ${code}`));

    expect(mapped).toBeInstanceOf(AppError);
    expect(mapped).toMatchObject({ statusCode, code: publicCode, message: `message for ${code}` });
  });

  it('has an HTTP mapping for every code the library can throw', () => {
    expect(Object.keys(INVENTORY_ERROR_HTTP).sort()).toEqual([...INVENTORY_ERROR_CODES].sort());
  });

  it('passes any other error through unchanged', () => {
    const other = new Error('boom');
    const appError = new AppError(403, 'forbidden', 'FORBIDDEN');

    expect(toAppError(other)).toBe(other);
    expect(toAppError(appError)).toBe(appError);
  });
});
