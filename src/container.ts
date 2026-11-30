import { InMemoryStore } from './db/memory-store';
import { InMemoryInventoryRepository } from './modules/inventory/inventory.memory-repository';
import { InventoryService } from './modules/inventory/inventory.service';
import { InMemoryOrdersRepository } from './modules/orders/orders.memory-repository';
import { OrdersService } from './modules/orders/orders.service';
import { createLogger, type AppLogger } from './utils/logger';

export interface Container {
  logger: AppLogger;
  inventoryService: InventoryService;
  ordersService: OrdersService;
}

export interface ContainerOptions {
  logger?: AppLogger;
  store?: InMemoryStore;
}

/**
 * Composition Root: the only place where concrete implementations are created
 * and wired together through constructors.
 */
export const createContainer = ({
  logger = createLogger(),
  store = new InMemoryStore(),
}: ContainerOptions = {}): Container => {
  const inventoryRepository = new InMemoryInventoryRepository(store, logger);
  const ordersRepository = new InMemoryOrdersRepository(store, logger);

  const inventoryService = new InventoryService(inventoryRepository, logger);
  const ordersService = new OrdersService(ordersRepository, inventoryService, logger);

  return { logger, inventoryService, ordersService };
};
