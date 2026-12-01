import { Prisma } from '@prisma/client';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Driver adapter details: `meta.driverAdapterError.cause` (Prisma v7 + @prisma/adapter-pg). */
export const adapterCause = (meta: unknown): Record<string, unknown> | undefined => {
  const adapterError = isRecord(meta) ? meta.driverAdapterError : undefined;
  const cause = isRecord(adapterError) ? adapterError.cause : undefined;
  return isRecord(cause) ? cause : undefined;
};

/** Name of the violated index/constraint, e.g. `Inventory_sku_key`. */
export const constraintName = (meta: unknown): string | undefined => {
  const constraint = adapterCause(meta)?.constraint;
  return isRecord(constraint) && typeof constraint.index === 'string'
    ? constraint.index
    : undefined;
};

export const isPrismaError = (
  error: unknown,
  ...codes: string[]
): error is Prisma.PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError && codes.includes(error.code);

export const IDEMPOTENCY_KEY_INDEX = 'Order_userId_idempotencyKey_key';

/**
 * Errors after which re-running the whole transaction can succeed:
 * - serialization failure or deadlock (PostgreSQL 40001 / 40P01): P2034 for
 *   model queries, adapter kind TransactionWriteConflict for raw queries;
 * - P2002 on the Idempotency-Key index only: a concurrent request of the same
 *   user committed first, and the retry replays that order. Any other unique
 *   violation (e.g. sku) is final and is not retried.
 */
export const isRetryableTransactionError = (error: unknown): boolean => {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }
  if (error.code === 'P2034' || adapterCause(error.meta)?.kind === 'TransactionWriteConflict') {
    return true;
  }
  return error.code === 'P2002' && constraintName(error.meta) === IDEMPOTENCY_KEY_INDEX;
};
