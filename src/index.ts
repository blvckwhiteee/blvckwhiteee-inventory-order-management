import { buildApp } from './app';
import { createContainer } from './container';
import { createPrismaClient } from './db/prisma';
import { createLogger } from './utils/logger';

const logger = createLogger();
const prisma = createPrismaClient(process.env.DATABASE_URL, logger);

const start = async () => {
  try {
    await prisma.$queryRaw`SELECT now()`;
    logger.info('database connection established (fail-fast check passed)');

    const app = buildApp(createContainer({ logger, prisma }));
    await app.listen({ port: Number(process.env.PORT ?? 3000) });
  } catch (err) {
    logger.fatal({ err }, 'failed to start server');
    process.exit(1);
  }
};

start();
