import type { AppLogger } from '../../utils/logger';

export interface ReserveItemDto {
  itemId: string;
  quantity: number;
}

export interface IInventoryService {
  reserveStock(items: ReserveItemDto[]): Promise<boolean>;
}

export class InventoryService implements IInventoryService {
  constructor(private readonly logger: AppLogger) {}

  async reserveStock(items: ReserveItemDto[]): Promise<boolean> {
    this.logger.debug({ itemCount: items.length }, 'reserve stock requested');
    if (items.length === 0) {
      return false;
    }
    throw new Error('Not implemented');
  }
}
