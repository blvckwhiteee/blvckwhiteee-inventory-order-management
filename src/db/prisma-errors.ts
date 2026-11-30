import { Prisma } from '@prisma/client';

export const isPrismaError = (
  error: unknown,
  ...codes: string[]
): error is Prisma.PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError && codes.includes(error.code);

/**
 * Errors after which re-running the whole transaction can succeed:
 * - P2034: serialization failure or deadlock (PostgreSQL 40001 / 40P01);
 * - P2002: a concurrent transaction committed the same unique value first
 *   (e.g. Idempotency-Key); the retry re-reads the committed state.
 */
export const isRetryableTransactionError = (error: unknown): boolean =>
  isPrismaError(error, 'P2034', 'P2002');
