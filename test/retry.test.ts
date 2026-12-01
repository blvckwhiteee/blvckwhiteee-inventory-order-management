import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { isRetryableTransactionError } from '../src/db/prisma-errors';
import { withRetry } from '../src/db/retry';

const prismaError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('test error', { code, clientVersion: 'test', meta });

const adapterMeta = (cause: Record<string, unknown>) => ({
  driverAdapterError: { name: 'DriverAdapterError', cause },
});

describe('withRetry', () => {
  it('retries retryable errors and returns the first successful result', async () => {
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(prismaError('P2034'))
      .mockRejectedValueOnce(prismaError('P2034'))
      .mockResolvedValue('ok');
    const onRetry = vi.fn();

    const result = await withRetry(operation, {
      retries: 3,
      baseDelayMs: 1,
      isRetryable: isRetryableTransactionError,
      onRetry,
    });

    expect(result).toBe('ok');
    expect(operation).toHaveBeenCalledTimes(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('gives up after the configured number of retries', async () => {
    const error = prismaError('P2034');
    const operation = vi.fn<() => Promise<string>>().mockRejectedValue(error);

    await expect(
      withRetry(operation, {
        retries: 2,
        baseDelayMs: 1,
        isRetryable: isRetryableTransactionError,
      }),
    ).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it('does not retry non-transient errors', async () => {
    const error = prismaError('P2025');
    const operation = vi.fn<() => Promise<string>>().mockRejectedValue(error);

    await expect(
      withRetry(operation, {
        retries: 3,
        baseDelayMs: 1,
        isRetryable: isRetryableTransactionError,
      }),
    ).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('retries serialization failures and deadlocks (model and raw queries)', () => {
    expect(isRetryableTransactionError(prismaError('P2034'))).toBe(true);
    expect(
      isRetryableTransactionError(
        prismaError('P2010', adapterMeta({ kind: 'TransactionWriteConflict' })),
      ),
    ).toBe(true);
  });

  it('retries P2002 only on the Idempotency-Key index', () => {
    expect(
      isRetryableTransactionError(
        prismaError(
          'P2002',
          adapterMeta({ constraint: { index: 'Order_userId_idempotencyKey_key' } }),
        ),
      ),
    ).toBe(true);
    expect(
      isRetryableTransactionError(
        prismaError('P2002', adapterMeta({ constraint: { index: 'Inventory_sku_key' } })),
      ),
    ).toBe(false);
    expect(isRetryableTransactionError(prismaError('P2002'))).toBe(false);
  });

  it('does not retry other errors', () => {
    expect(isRetryableTransactionError(prismaError('P2003'))).toBe(false);
    expect(isRetryableTransactionError(new Error('boom'))).toBe(false);
  });
});
