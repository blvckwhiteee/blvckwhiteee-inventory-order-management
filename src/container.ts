import { InMemoryStore } from './db/memory-store';
import { InMemoryTransactionManager } from './db/memory-transaction-manager';
import type { DbClient } from './db/prisma';
import { PrismaUnitOfWork } from './db/prisma-unit-of-work';
import type { ITransactionManager } from './db/transaction';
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
  prisma?: DbClient;
  store?: InMemoryStore;
}

interface Persistence {
  transactions: ITransactionManager;
  inventoryRepository: IInventoryRepository;
  ordersRepository: IOrdersRepository;
}

const createPersistence = (
  logger: AppLogger,
  prisma: DbClient | undefined,
  store: InMemoryStore,
): Persistence => {
  if (prisma) {
    const unitOfWork = new PrismaUnitOfWork(prisma, logger);
    return {
      transactions: unitOfWork,
      inventoryRepository: new PrismaInventoryRepository(unitOfWork, logger),
      ordersRepository: new PrismaOrdersRepository(unitOfWork, logger),
    };
  }
  return {
    transactions: new InMemoryTransactionManager(store),
    inventoryRepository: new InMemoryInventoryRepository(store, logger),
    ordersRepository: new InMemoryOrdersRepository(store, logger),
  };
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
  const { transactions, inventoryRepository, ordersRepository } = createPersistence(
    logger,
    prisma,
    store,
  );

  const inventoryService = new InventoryService(inventoryRepository, transactions, logger);
  const ordersService = new OrdersService(ordersRepository, inventoryService, transactions, logger);

  return { logger, inventoryService, ordersService };
};
