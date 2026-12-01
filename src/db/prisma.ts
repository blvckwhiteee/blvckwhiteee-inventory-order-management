import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { runOutsideRequest } from '../utils/context';
import type { AppLogger } from '../utils/logger';

export interface PoolSettings {
  /** Maximum number of pooled connections (DB_POOL_MAX). */
  max: number;
  /** Time to establish a connection before failing (DB_CONNECT_TIMEOUT_MS). */
  connectTimeoutMs: number;
  /** Server-side statement_timeout (DB_STATEMENT_TIMEOUT_MS). */
  statementTimeoutMs: number;
}

const readPositiveInt = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

export const poolSettingsFromEnv = (): PoolSettings => ({
  max: readPositiveInt('DB_POOL_MAX', 10),
  connectTimeoutMs: readPositiveInt('DB_CONNECT_TIMEOUT_MS', 5_000),
  statementTimeoutMs: readPositiveInt('DB_STATEMENT_TIMEOUT_MS', 10_000),
});

/**
 * Dropped idle connections and broken sockets are otherwise invisible in app logs.
 *
 * pg socket callbacks keep the AsyncLocalStorage context of whichever request
 * opened the socket, long after that request finished. An idle pool error
 * belongs to no request, so it is logged outside any context (traceId
 * "system"). onConnectionError fires for a connection checked out by an active
 * transaction, so it keeps the context of the request holding that transaction.
 */
export const createPoolErrorHandlers = (logger: AppLogger) => ({
  onPoolError: (err: Error) => runOutsideRequest(() => logger.error({ err }, 'db pool error')),
  onConnectionError: (err: Error) => logger.error({ err }, 'db connection error'),
});

/**
 * Size of a query result for the log, without logging the data itself:
 * list -> length, { count } (updateMany/createMany/deleteMany) -> count,
 * null -> 0, single record -> 1, number ($executeRaw) -> that number.
 */
export const affectedRows = (result: unknown): number => {
  if (Array.isArray(result)) {
    return result.length;
  }
  if (typeof result === 'number') {
    return result;
  }
  if (result === null || result === undefined) {
    return 0;
  }
  if (typeof result === 'object' && 'count' in result && typeof result.count === 'number') {
    return result.count;
  }
  return 1;
};

export const elapsedMs = (startedAt: number): number =>
  Math.round((performance.now() - startedAt) * 100) / 100;

/**
 * Prisma client with a query extension that logs every database operation
 * (model calls and raw queries) through the context-bound logger, so each
 * line carries the traceId/userId of the current request.
 *
 * Without timeouts pg waits forever for an unresponsive host, so a request
 * (and the fail-fast check on startup) would hang instead of failing with 503.
 */
export const createPrismaClient = (
  connectionString: string | undefined,
  logger: AppLogger,
  settings: PoolSettings = poolSettingsFromEnv(),
) => {
  const pool = new Pool({
    connectionString,
    max: settings.max,
    connectionTimeoutMillis: settings.connectTimeoutMs,
    statement_timeout: settings.statementTimeoutMs,
    // Client-side guard for a network that drops packets mid-query.
    query_timeout: settings.statementTimeoutMs + 1_000,
  });

  const adapter = new PrismaPg(pool, createPoolErrorHandlers(logger));

  return new PrismaClient({ adapter }).$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        const startedAt = performance.now();
        return query(args).then(
          (result) => {
            logger.info(
              {
                db: {
                  model,
                  operation,
                  durationMs: elapsedMs(startedAt),
                  status: 'ok',
                  rows: affectedRows(result),
                },
              },
              'db query',
            );
            return result;
          },
          (err: unknown) => {
            logger.warn(
              { db: { model, operation, durationMs: elapsedMs(startedAt), status: 'error' }, err },
              'db query failed',
            );
            throw err;
          },
        );
      },
    },
  });
};

export type DbClient = ReturnType<typeof createPrismaClient>;
