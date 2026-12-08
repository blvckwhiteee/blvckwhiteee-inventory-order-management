import { buildApp } from './app';
import { createContainer, type Container } from './container';
import { InMemoryStore } from './db/memory-store';
import { createPrismaClient } from './db/prisma';
import { createLogger } from './utils/logger';
import { resolveAppVersion } from './utils/version';

type Storage = 'memory' | 'postgres';

const logger = createLogger();

/** `--storage=memory` (CLI) or STORAGE env; PostgreSQL by default. */
const resolveStorage = (): Storage => {
  const cliValue = process.argv.find((arg) => arg.startsWith('--storage='))?.split('=')[1];
  const value = cliValue ?? process.env.STORAGE ?? 'postgres';
  if (value !== 'memory' && value !== 'postgres') {
    throw new Error(`Unsupported storage "${value}", expected "memory" or "postgres"`);
  }
  return value;
};

const createPostgresContainer = async (): Promise<Container> => {
  const prisma = createPrismaClient(process.env.DATABASE_URL, logger);
  await prisma.$queryRaw`SELECT now()`;
  logger.info('database connection established (fail-fast check passed)');
  return createContainer({ logger, prisma });
};

const start = async () => {
  try {
    const storage = resolveStorage();
    const container =
      storage === 'memory'
        ? createContainer({ logger, store: InMemoryStore.withDemoData() })
        : await createPostgresContainer();

    const version = resolveAppVersion();
    const app = buildApp(container, { version });
    // HOST=0.0.0.0 in containers (Dockerfile); localhost by default for local runs.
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
