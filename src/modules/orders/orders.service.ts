import type { IInventoryService, ReserveItemDto } from '../inventory/inventory.service';
import { AppError } from '../../utils/AppError';
import type { AppLogger } from '../../utils/logger';

export class OrdersService {
  constructor(
    private readonly inventoryService: IInventoryService,
    private readonly logger: AppLogger,
  ) {}

  async createOrder(userId: string, items: ReserveItemDto[]): Promise<void> {
    if (!userId) {
      throw new AppError(400, 'User ID is required', 'VALIDATION_ERROR');
    }

    this.logger.info({ itemCount: items.length }, 'create order requested');
    const isReserved = await this.inventoryService.reserveStock(items);
    if (!isReserved) {
      throw new AppError(409, 'Insufficient stock', 'INSUFFICIENT_STOCK');
    }
  }
}
