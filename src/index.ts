import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { buildApp } from './app';
import { createContainer } from './container';

const connectionString = process.env.DATABASE_URL;
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const container = createContainer();
const app = buildApp(container);

const start = async () => {
  try {
    await prisma.$queryRaw`SELECT now()`;
    container.logger.info('database connection established (fail-fast check passed)');

    await app.listen({ port: Number(process.env.PORT ?? 3000) });
  } catch (err) {
    container.logger.fatal({ err }, 'failed to start server');
    process.exit(1);
  }
};

start();
