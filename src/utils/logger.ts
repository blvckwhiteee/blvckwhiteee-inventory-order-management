import pino, { type DestinationStream, type Logger } from 'pino';
import { getContext, SYSTEM_TRACE_ID } from './context';

export type AppLogger = Logger;

export interface LoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

/**
 * Context-bound logger: every line (including child loggers such as Fastify's
 * request.log) gets traceId and userId from AsyncLocalStorage via pino mixin.
 * Lines written outside a request carry traceId "system".
 */
export const createLogger = ({
  level = process.env.LOG_LEVEL ?? 'info',
  destination,
}: LoggerOptions = {}): AppLogger => {
  const options = {
    level,
    mixin: () => {
      const context = getContext();
      if (!context) {
        return { traceId: SYSTEM_TRACE_ID };
      }
      return context.userId
        ? { traceId: context.traceId, userId: context.userId }
        : { traceId: context.traceId };
    },
  };

  return destination ? pino(options, destination) : pino(options);
};
