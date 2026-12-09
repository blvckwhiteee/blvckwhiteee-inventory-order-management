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

export interface CatalogQuery {
  limit?: number;
  after?: string;
}

export interface CatalogPage {
  items: InventoryItem[];
  nextCursor: string | null;
}

export interface StockReservation {
  inventoryId: string;
  quantity: number;
}

export interface IInventoryService {
  reserveStock(items: StockReservation[]): Promise<void>;
  releaseStock(items: StockReservation[]): Promise<void>;
}
