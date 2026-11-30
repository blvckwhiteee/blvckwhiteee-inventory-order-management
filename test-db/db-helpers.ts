import { existsSync } from 'node:fs';
import { buildApp, type App } from '../src/app';
import { createContainer } from '../src/container';
import { createPrismaClient } from '../src/db/prisma';
import { createLogger, type AppLogger } from '../src/utils/logger';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export interface LogLine {
  msg: string;
  traceId?: string;
  db?: { model?: string; operation: string; durationMs: number; status: string };
}

const silentLogger: AppLogger = createLogger({ level: 'silent' });

export const prisma = createPrismaClient(process.env.DATABASE_URL, silentLogger);

export const resetDatabase = async (): Promise<void> => {
  await prisma.$executeRaw`TRUNCATE "OrderItem", "Order", "Inventory", "User" CASCADE`;
};

export const createUser = (id: string) =>
  prisma.user.create({ data: { id, email: `${id}@example.test` } });

export const createDbApp = (): App => buildApp(createContainer({ logger: silentLogger, prisma }));

/** App on PostgreSQL whose logs (including Prisma query logs) are captured as JSON lines. */
export const createTracedDbApp = () => {
  const lines: LogLine[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (chunk: string) => lines.push(JSON.parse(chunk) as LogLine) },
  });
  const client = createPrismaClient(process.env.DATABASE_URL, logger);
  const app = buildApp(createContainer({ logger, prisma: client }));
  const close = async (): Promise<void> => {
    await app.close();
    await client.$disconnect();
  };
  return { app, lines, close };
};
