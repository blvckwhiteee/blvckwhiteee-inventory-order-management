import { AsyncLocalStorage } from 'node:async_hooks';
import { Prisma } from '@prisma/client';
import { AppError } from '../utils/AppError';
import type { AppLogger } from '../utils/logger';
import { elapsedMs, type DbClient } from './prisma';
import { isRetryableTransactionError } from './prisma-errors';
import { withRetry } from './retry';
import type { ITransactionManager } from './transaction';

type TransactionClient = Parameters<Parameters<DbClient['$transaction']>[0]>[0];

const errorCode = (error: unknown): string => {
  if (error instanceof AppError || error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code;
  }
  return error instanceof Error ? error.name : 'UNKNOWN';
};

/**
 * Keeps the active Prisma transaction in AsyncLocalStorage, so repositories
 * transparently join it via `client` without passing `tx` through services.
 * BEGIN/COMMIT/ROLLBACK are invisible to the query extension, so the outcome
 * of every attempt is logged here.
 */
export class PrismaUnitOfWork implements ITransactionManager {
  private readonly transactionStorage = new AsyncLocalStorage<TransactionClient>();

  constructor(
    private readonly prisma: DbClient,
    private readonly logger: AppLogger,
  ) {}

  /** The current transaction client, or the root client outside a transaction. */
  get client(): TransactionClient {
    return this.transactionStorage.getStore() ?? this.prisma;
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.transactionStorage.getStore()) {
      return work();
    }

    let attempt = 0;
    return withRetry(
      () => {
        attempt += 1;
        return this.runAttempt(work, attempt);
      },
      {
        retries: 3,
        baseDelayMs: 20,
        isRetryable: isRetryableTransactionError,
        onRetry: (err, failedAttempt) =>
          this.logger.warn({ err, attempt: failedAttempt }, 'transaction retry'),
      },
    );
  }

  private runAttempt<T>(work: () => Promise<T>, attempt: number): Promise<T> {
    const startedAt = performance.now();
    return this.prisma
      .$transaction((tx) => this.transactionStorage.run(tx, work), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 5_000,
        timeout: 10_000,
      })
      .then(
        (result) => {
          this.logger.info(
            {
              db: {
                operation: 'transaction',
                status: 'committed',
                attempt,
                durationMs: elapsedMs(startedAt),
              },
            },
            'transaction committed',
          );
          return result;
        },
        (err: unknown) => {
          this.logger.warn(
            {
              db: {
                operation: 'transaction',
                status: 'rolled_back',
                attempt,
                durationMs: elapsedMs(startedAt),
                errorCode: errorCode(err),
              },
            },
            'transaction rolled back',
          );
          throw err;
        },
      );
  }
}
