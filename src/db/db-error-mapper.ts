import { Prisma } from '@prisma/client';
import { AppError } from '../utils/AppError';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Driver adapter details: `meta.driverAdapterError.cause` (Prisma v7 + @prisma/adapter-pg). */
const adapterCause = (meta: unknown): Record<string, unknown> | undefined => {
  const adapterError = isRecord(meta) ? meta.driverAdapterError : undefined;
  const cause = isRecord(adapterError) ? adapterError.cause : undefined;
  return isRecord(cause) ? cause : undefined;
};

const constraintName = (meta: unknown): string | undefined => {
  const constraint = adapterCause(meta)?.constraint;
  return isRecord(constraint) && typeof constraint.index === 'string'
    ? constraint.index
    : undefined;
};

const CONNECTION_ERROR_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028']);
const CONNECTION_ERROR_KINDS = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'SocketTimeout',
]);

const UNIQUE_CONSTRAINT_ERRORS: Record<string, { code: string; message: string }> = {
  Inventory_sku_key: { code: 'SKU_ALREADY_EXISTS', message: 'SKU already exists' },
  Order_userId_idempotencyKey_key: {
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    message: 'A request with this Idempotency-Key is already being processed',
  },
};

const FOREIGN_KEY_ERRORS: Record<string, { code: string; message: string }> = {
  Order_userId_fkey: { code: 'USER_NOT_FOUND', message: 'User not found' },
  OrderItem_inventoryId_fkey: { code: 'INVENTORY_NOT_FOUND', message: 'Inventory item not found' },
};

/**
 * Timeouts raised by the `pg` client itself. The adapter passes them through as
 * plain Errors without a code, so the exact pg messages are the only signal.
 */
const PG_CLIENT_TIMEOUT_MESSAGES = new Set([
  'Connection terminated due to connection timeout',
  'timeout exceeded when trying to connect',
  'Query read timeout',
]);

/** PostgreSQL 57014: statement cancelled by statement_timeout. */
const QUERY_CANCELED = '57014';

const unavailable = () =>
  new AppError(503, 'Database is temporarily unavailable', 'DATABASE_UNAVAILABLE');

const timedOut = () => new AppError(503, 'Database query timed out', 'DATABASE_TIMEOUT');

/**
 * Translates Prisma/PostgreSQL failures into HTTP-level AppErrors.
 * Returns null for errors that are not database errors.
 */
export const mapDatabaseError = (error: unknown): AppError | null => {
  if (error instanceof Prisma.PrismaClientInitializationError) {
    return unavailable();
  }
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return error instanceof Error && PG_CLIENT_TIMEOUT_MESSAGES.has(error.message)
      ? unavailable()
      : null;
  }

  const cause = adapterCause(error.meta);
  if (
    CONNECTION_ERROR_CODES.has(error.code) ||
    (typeof cause?.kind === 'string' && CONNECTION_ERROR_KINDS.has(cause.kind))
  ) {
    return unavailable();
  }
  if (cause?.originalCode === QUERY_CANCELED) {
    return timedOut();
  }

  switch (error.code) {
    case 'P2002': {
      const known = UNIQUE_CONSTRAINT_ERRORS[constraintName(error.meta) ?? ''];
      return known
        ? new AppError(409, known.message, known.code)
        : new AppError(409, 'Unique constraint violated', 'UNIQUE_CONSTRAINT_VIOLATION');
    }
    case 'P2003': {
      const known = FOREIGN_KEY_ERRORS[constraintName(error.meta) ?? ''];
      return known
        ? new AppError(404, known.message, known.code)
        : new AppError(404, 'Related record not found', 'RELATED_RECORD_NOT_FOUND');
    }
    case 'P2025':
      return new AppError(404, 'Record not found', 'RECORD_NOT_FOUND');
    case 'P2034':
      return new AppError(
        503,
        'Transaction conflict persisted after retries, please retry',
        'TRANSACTION_CONFLICT',
      );
    default:
      return null;
  }
};
