import { existsSync } from 'node:fs';
import { buildApp, type App } from '../src/app';
import { createContainer } from '../src/container';
import { createPrismaClient } from '../src/db/prisma';
import { createLogger, type AppLogger } from '../src/utils/logger';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export const prisma = createPrismaClient(process.env.DATABASE_URL);

export const resetDatabase = async (): Promise<void> => {
  await prisma.$executeRaw`TRUNCATE "OrderItem", "Order", "Inventory", "User" CASCADE`;
};

export const createUser = (id: string) =>
  prisma.user.create({ data: { id, email: `${id}@example.test` } });

export const createDbApp = (logger: AppLogger = createLogger({ level: 'silent' })): App =>
  buildApp(createContainer({ logger, prisma }));
