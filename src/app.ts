import Fastify, { LogController } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Container } from './container';
import { contextStorage, getTraceId } from './utils/context';
import { AppError } from './utils/AppError';

const TRACE_HEADER = 'x-trace-id';
const USER_HEADER = 'x-user-id';
const SAFE_HEADER_VALUE = /^[A-Za-z0-9._:-]{1,128}$/;

const readHeader = (value: string | string[] | undefined): string | undefined => {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed && SAFE_HEADER_VALUE.test(trimmed) ? trimmed : undefined;
};

export const buildApp = (container: Container) => {
  const app = Fastify({
    loggerInstance: container.logger,
    // Request lifecycle is logged by our hooks inside AsyncLocalStorage context.
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: (req) => readHeader(req.headers[TRACE_HEADER]) ?? randomUUID(),
  });

  app.addHook('onRequest', (request, reply, done) => {
    const traceId = request.id;
    const userId = readHeader(request.headers[USER_HEADER]);
    reply.header(TRACE_HEADER, traceId);

    contextStorage.run({ traceId, userId }, () => {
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

  app.setErrorHandler((error, request, reply) => {
    const traceId = getTraceId();

    if (error instanceof AppError) {
      request.log.warn({ err: error }, 'business logic error');
      return reply.status(error.statusCode).send({
        error: error.code,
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

  app.get('/health', async () => ({
    status: 'ok',
    traceId: getTraceId(),
  }));

  return app;
};

export type App = ReturnType<typeof buildApp>;
