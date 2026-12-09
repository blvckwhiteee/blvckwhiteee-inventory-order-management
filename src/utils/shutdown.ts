import type { AppLogger } from './logger';

export interface ShutdownDeps {
  closeServer: () => Promise<void>;
  disconnect: () => Promise<void>;
  logger: AppLogger;
  exit: (code: number) => void;
  timeoutMs: number;
}

export const createShutdown = ({
  closeServer,
  disconnect,
  logger,
  exit,
  timeoutMs,
}: ShutdownDeps) => {
  let started = false;

  return async (signal: string): Promise<void> => {
    if (started) {
      logger.warn({ signal }, 'shutdown already in progress');
      return;
    }
    started = true;
    logger.info({ signal, timeoutMs }, 'shutdown started');

    const timer = setTimeout(() => {
      logger.error({ timeoutMs }, 'shutdown timed out, forcing exit');
      exit(1);
    }, timeoutMs);
    timer.unref();

    try {
      await closeServer();
      await disconnect();
      logger.info('shutdown complete');
      exit(0);
    } catch (err) {
      logger.error({ err }, 'shutdown failed');
      exit(1);
    } finally {
      clearTimeout(timer);
    }
  };
};
