import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { contextStorage, getTraceId } from './utils/context';
import { AppError } from './utils/AppError';

export const buildApp = () => {
  const app = Fastify({ logger: true });

  app.addHook('onRequest', (request, _reply, done) => {
    const traceId = (request.headers['x-trace-id'] as string) || randomUUID();
    contextStorage.run({ traceId }, () => done());
  });

  app.setErrorHandler((error, request, reply) => {
    const traceId = getTraceId();

    if (error instanceof AppError) {
      request.log.warn({ traceId, err: error }, 'Business Logic Error');
      return reply.status(error.statusCode).send({
        error: error.code,
        message: error.message,
        traceId,
      });
    }

    request.log.error({ traceId, err: error }, 'Unhandled Internal Error');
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
