import { InventoryService, type IInventoryService } from './modules/inventory/inventory.service';
import { OrdersService } from './modules/orders/orders.service';
import { createLogger, type AppLogger } from './utils/logger';

export interface Container {
  logger: AppLogger;
  inventoryService: IInventoryService;
  ordersService: OrdersService;
}

export interface ContainerOptions {
  logger?: AppLogger;
}

/**
 * Composition Root: the only place where concrete implementations are created
 * and wired together through constructors.
 */
export const createContainer = ({ logger = createLogger() }: ContainerOptions = {}): Container => {
  const inventoryService = new InventoryService(logger);
  const ordersService = new OrdersService(inventoryService, logger);

  return { logger, inventoryService, ordersService };
};
