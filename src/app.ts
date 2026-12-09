import Fastify, { LogController, type FastifyError } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Container } from './container';
import { toAppError } from './modules/inventory/inventory-errors';
import { inventoryRoutes } from './modules/inventory/inventory.routes';
import { ordersRoutes } from './modules/orders/orders.routes';
import { contextStorage, getCorrelationId, getTraceId } from './utils/context';
import { mapDatabaseError } from './db/db-error-mapper';
import { AppError } from './utils/AppError';
import { DEFAULT_VERSION } from './utils/version';

const TRACE_HEADER = 'x-trace-id';
const CORRELATION_HEADER = 'x-correlation-id';
const USER_HEADER = 'x-user-id';
const SAFE_HEADER_VALUE = /^[A-Za-z0-9._:-]{1,128}$/;

const readHeader = (value: string | string[] | undefined): string | undefined => {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed && SAFE_HEADER_VALUE.test(trimmed) ? trimmed : undefined;
};

const CLIENT_ERROR_CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

const isValidationError = (error: unknown): error is FastifyError =>
  error instanceof Error && 'validation' in error && Array.isArray(error.validation);

const isClientError = (error: unknown): error is FastifyError & { statusCode: number } =>
  error instanceof Error &&
  'statusCode' in error &&
  typeof error.statusCode === 'number' &&
  error.statusCode >= 400 &&
  error.statusCode < 500;

export interface AppOptions {
  /** Exposed by GET /version (see resolveAppVersion). */
  version?: string;
}

export const buildApp = (container: Container, { version = DEFAULT_VERSION }: AppOptions = {}) => {
  const app = Fastify({
    loggerInstance: container.logger,
    // Request lifecycle is logged by our hooks inside AsyncLocalStorage context.
    logController: new LogController({ disableRequestLogging: true }),
    // The business-process ID is always ours: a client reusing the same x-trace-id
    // must not merge the logs of different requests. Its value becomes correlationId.
    genReqId: () => randomUUID(),
    // Reject unknown fields instead of silently stripping them.
    ajv: { customOptions: { removeAdditional: false } },
  });

  app.addHook('onRequest', (request, reply, done) => {
    const traceId = request.id;
    const correlationId = readHeader(request.headers[TRACE_HEADER]);
    const userId = readHeader(request.headers[USER_HEADER]);
    reply.header(TRACE_HEADER, traceId);
    if (correlationId) {
      reply.header(CORRELATION_HEADER, correlationId);
    }

    contextStorage.run({ traceId, correlationId, userId }, () => {
      request.log.info({ method: request.method, url: request.url }, 'incoming request');
      done();
    });
  });

  app.addHook('onResponse', (request, reply, done) => {
    request.log.info(
      { statusCode: reply.statusCode, responseTime: reply.elapsedTime },
      'request completed',
    );
    done();
  });

  app.setErrorHandler((thrown, request, reply) => {
    const traceId = getTraceId();
    const error = toAppError(thrown);

    if (error instanceof AppError) {
      request.log.warn({ err: error }, 'business logic error');
      return reply.status(error.statusCode).send({
        error: error.code,
        message: error.message,
        traceId,
      });
    }

    const databaseError = mapDatabaseError(error);
    if (databaseError) {
      const unavailable = databaseError.statusCode === 503;
      request.log[unavailable ? 'error' : 'warn'](
        { err: error, mappedTo: databaseError.code },
        'database error',
      );
      if (unavailable) {
        reply.header('retry-after', '1');
      }
      return reply.status(databaseError.statusCode).send({
        error: databaseError.code,
        message: databaseError.message,
        traceId,
      });
    }

    if (isValidationError(error)) {
      request.log.warn({ err: error }, 'request validation failed');
      return reply.status(400).send({
        error: 'VALIDATION_ERROR',
        message: error.message,
        traceId,
      });
    }

    // Fastify's own 4xx errors (malformed JSON, wrong content-type, ...) use the
    // public error codes from spec.md instead of internal FST_ERR_* codes.
    if (isClientError(error)) {
      request.log.warn({ err: error, fastifyCode: error.code }, 'client error');
      return reply.status(error.statusCode).send({
        error: CLIENT_ERROR_CODES[error.statusCode] ?? 'BAD_REQUEST',
        message: error.message,
        traceId,
      });
    }

    request.log.error({ err: error }, 'unhandled internal error');
    return reply.status(500).send({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'Something went wrong',
      traceId,
    });
  });

  app.setNotFoundHandler((request, reply) => {
    request.log.warn('route not found');
    return reply.status(404).send({
      error: 'ROUTE_NOT_FOUND',
      message: `Route ${request.method} ${request.url} not found`,
      traceId: getTraceId(),
    });
  });

  app.get('/version', async () => ({ version, traceId: getTraceId() }));

  app.get('/health', async () => ({
    status: 'ok',
    traceId: getTraceId(),
    ...(getCorrelationId() && { correlationId: getCorrelationId() }),
  }));

  app.get('/ready', async () => {
    await container.checkReadiness();
    return { status: 'ready', traceId: getTraceId() };
  });

  app.register(inventoryRoutes(container.inventoryService));
  app.register(ordersRoutes(container.ordersService));

  return app;
};

export type App = ReturnType<typeof buildApp>;
