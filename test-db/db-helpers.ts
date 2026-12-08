import { buildApp, type App } from '../src/app';
import { createContainer } from '../src/container';
import { createPrismaClient } from '../src/db/prisma';
import { createLogger, type AppLogger } from '../src/utils/logger';
import { STAFF_ID } from '../test/helpers';
import { resolveTestDatabaseUrl } from './test-database';

const testDatabaseUrl = resolveTestDatabaseUrl();

export interface LogLine {
  msg: string;
  traceId?: string;
  correlationId?: string;
  db?: {
    model?: string;
    operation: string;
    durationMs: number;
    status: string;
    attempt?: number;
    errorCode?: string;
    rows?: number;
  };
}

const silentLogger: AppLogger = createLogger({ level: 'silent' });

export const prisma = createPrismaClient(testDatabaseUrl, silentLogger);

/** Empties all tables and re-creates the STAFF user that createItem() acts as. */
export const resetDatabase = async (): Promise<void> => {
  await prisma.$executeRaw`TRUNCATE "OrderItem", "Order", "Inventory", "User" CASCADE`;
  await prisma.user.create({
    data: { id: STAFF_ID, email: `${STAFF_ID}@example.test`, role: 'STAFF' },
  });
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
  const client = createPrismaClient(testDatabaseUrl, logger);
  const app = buildApp(createContainer({ logger, prisma: client }));
  const close = async (): Promise<void> => {
    await app.close();
    await client.$disconnect();
  };
  return { app, lines, close };
};
