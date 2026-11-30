import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import type { AppLogger } from '../utils/logger';

const elapsedMs = (startedAt: number): number =>
  Math.round((performance.now() - startedAt) * 100) / 100;

/**
 * Prisma client with a query extension that logs every database operation
 * (model calls and raw queries) through the context-bound logger, so each
 * line carries the traceId/userId of the current request.
 */
export const createPrismaClient = (connectionString: string | undefined, logger: AppLogger) =>
  new PrismaClient({ adapter: new PrismaPg(new Pool({ connectionString })) }).$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        const startedAt = performance.now();
        return query(args).then(
          (result) => {
            logger.info(
              { db: { model, operation, durationMs: elapsedMs(startedAt), status: 'ok' } },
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

export type DbClient = ReturnType<typeof createPrismaClient>;
