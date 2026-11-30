import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { isRetryableTransactionError } from '../src/db/prisma-errors';
import { withRetry } from '../src/db/retry';

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('test error', { code, clientVersion: 'test' });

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

  it('classifies serialization/deadlock and unique races as retryable', () => {
    expect(isRetryableTransactionError(prismaError('P2034'))).toBe(true);
    expect(isRetryableTransactionError(prismaError('P2002'))).toBe(true);
    expect(isRetryableTransactionError(prismaError('P2003'))).toBe(false);
    expect(isRetryableTransactionError(new Error('boom'))).toBe(false);
  });
});
