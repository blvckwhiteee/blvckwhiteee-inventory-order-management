export interface InventoryItem {
  id: string;
  sku: string;
  name: string;
  stockQuantity: number;
}

export interface CreateInventoryItemInput {
  sku: string;
  name: string;
  stockQuantity: number;
}

export interface StockReservation {
  inventoryId: string;
  quantity: number;
}

export interface IInventoryService {
  reserveStock(items: StockReservation[]): Promise<void>;
  releaseStock(items: StockReservation[]): Promise<void>;
}
