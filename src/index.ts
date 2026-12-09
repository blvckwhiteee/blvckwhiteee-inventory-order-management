import { buildApp } from './app';
import { createContainer, type Container } from './container';
import { InMemoryStore } from './db/memory-store';
import { createPrismaClient } from './db/prisma';
import { createLogger } from './utils/logger';
import { resolveAppVersion } from './utils/version';
import { createShutdown } from './utils/shutdown';

type Storage = 'memory' | 'postgres';

const logger = createLogger();

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000;

interface Runtime {
  container: Container;
  disconnect: () => Promise<void>;
}

/** `--storage=memory` (CLI) or STORAGE env; PostgreSQL by default. */
const resolveStorage = (): Storage => {
  const cliValue = process.argv.find((arg) => arg.startsWith('--storage='))?.split('=')[1];
  const value = cliValue ?? process.env.STORAGE ?? 'postgres';
  if (value !== 'memory' && value !== 'postgres') {
    throw new Error(`Unsupported storage "${value}", expected "memory" or "postgres"`);
  }
  return value;
};

const createPostgresRuntime = async (): Promise<Runtime> => {
  const prisma = createPrismaClient(process.env.DATABASE_URL, logger);
  await prisma.$queryRaw`SELECT now()`;
  logger.info('database connection established (fail-fast check passed)');
  return { container: createContainer({ logger, prisma }), disconnect: () => prisma.$disconnect() };
};

const start = async () => {
  try {
    const storage = resolveStorage();
    const { container, disconnect }: Runtime =
      storage === 'memory'
        ? {
            container: createContainer({ logger, store: InMemoryStore.withDemoData() }),
            disconnect: async () => {},
          }
        : await createPostgresRuntime();

    const version = resolveAppVersion();
    const app = buildApp(container, { version });

    const shutdown = createShutdown({
      closeServer: () => app.close(),
      disconnect,
      logger,
      exit: (code) => process.exit(code),
      timeoutMs: Number(process.env.SHUTDOWN_TIMEOUT_MS ?? DEFAULT_SHUTDOWN_TIMEOUT_MS),
    });
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.on(signal, (received) => void shutdown(received));
    }

    await app.listen({
      port: Number(process.env.PORT ?? 3000),
      host: process.env.HOST ?? 'localhost',
    });
    logger.info({ storage, version }, 'server started');
  } catch (err) {
    logger.fatal({ err }, 'failed to start server');
    process.exit(1);
  }
};

start();
