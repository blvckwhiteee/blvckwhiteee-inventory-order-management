export interface ReserveItemDto {
  itemId: string;
  quantity: number;
}

export interface IInventoryService {
  reserveStock(items: ReserveItemDto[]): Promise<boolean>;
}

export class InventoryService implements IInventoryService {
  async reserveStock(items: ReserveItemDto[]): Promise<boolean> {
    if (items.length === 0) {
      return false;
    }
    throw new Error('Not implemented');
  }
}
