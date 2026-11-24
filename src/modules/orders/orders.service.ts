import { IInventoryService, ReserveItemDto } from '../inventory/inventory.service';
import { AppError } from '../../utils/AppError';

export class OrdersService {
  constructor(private readonly inventoryService: IInventoryService) {}

  async createOrder(userId: string, items: ReserveItemDto[]): Promise<void> {
    if (!userId) {
      throw new AppError(400, 'User ID is required', 'VALIDATION_ERROR');
    }

    const isReserved = await this.inventoryService.reserveStock(items);
    if (!isReserved) {
      throw new AppError(409, 'Insufficient stock', 'INSUFFICIENT_STOCK');
    }
  }
}
