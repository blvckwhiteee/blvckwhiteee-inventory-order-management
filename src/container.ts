import type { PrismaClient } from '@prisma/client';
import { InMemoryStore } from './db/memory-store';
import { InMemoryInventoryRepository } from './modules/inventory/inventory.memory-repository';
import { PrismaInventoryRepository } from './modules/inventory/inventory.prisma-repository';
import { InventoryService } from './modules/inventory/inventory.service';
import type { IInventoryRepository } from './modules/inventory/inventory.types';
import { InMemoryOrdersRepository } from './modules/orders/orders.memory-repository';
import { PrismaOrdersRepository } from './modules/orders/orders.prisma-repository';
import { OrdersService } from './modules/orders/orders.service';
import type { IOrdersRepository } from './modules/orders/orders.types';
import { createLogger, type AppLogger } from './utils/logger';

export interface Container {
  logger: AppLogger;
  inventoryService: InventoryService;
  ordersService: OrdersService;
}

export interface ContainerOptions {
  logger?: AppLogger;
  /** When provided, repositories use PostgreSQL; otherwise the in-memory store. */
  prisma?: PrismaClient;
  store?: InMemoryStore;
}

interface Repositories {
  inventoryRepository: IInventoryRepository;
  ordersRepository: IOrdersRepository;
}

const createRepositories = (
  logger: AppLogger,
  prisma: PrismaClient | undefined,
  store: InMemoryStore,
): Repositories =>
  prisma
    ? {
        inventoryRepository: new PrismaInventoryRepository(prisma, logger),
        ordersRepository: new PrismaOrdersRepository(prisma, logger),
      }
    : {
        inventoryRepository: new InMemoryInventoryRepository(store, logger),
        ordersRepository: new InMemoryOrdersRepository(store, logger),
      };

/**
 * Composition Root: the only place where concrete implementations are created
 * and wired together through constructors.
 */
export const createContainer = ({
  logger = createLogger(),
  prisma,
  store = new InMemoryStore(),
}: ContainerOptions = {}): Container => {
  const { inventoryRepository, ordersRepository } = createRepositories(logger, prisma, store);

  const inventoryService = new InventoryService(inventoryRepository, logger);
  const ordersService = new OrdersService(ordersRepository, inventoryService, logger);

  return { logger, inventoryService, ordersService };
};
