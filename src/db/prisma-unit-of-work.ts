import { AsyncLocalStorage } from 'node:async_hooks';
import { Prisma } from '@prisma/client';
import type { AppLogger } from '../utils/logger';
import type { DbClient } from './prisma';
import { isRetryableTransactionError } from './prisma-errors';
import { withRetry } from './retry';
import type { ITransactionManager } from './transaction';

type TransactionClient = Parameters<Parameters<DbClient['$transaction']>[0]>[0];

/**
 * Keeps the active Prisma transaction in AsyncLocalStorage, so repositories
 * transparently join it via `client` without passing `tx` through services.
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

    return withRetry(
      () =>
        this.prisma.$transaction((tx) => this.transactionStorage.run(tx, work), {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 5_000,
          timeout: 10_000,
        }),
      {
        retries: 3,
        baseDelayMs: 20,
        isRetryable: isRetryableTransactionError,
        onRetry: (err, attempt) => this.logger.warn({ err, attempt }, 'transaction retry'),
      },
    );
  }
}
