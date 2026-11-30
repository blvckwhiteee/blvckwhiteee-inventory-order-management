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

export interface IInventoryRepository {
  findAll(): Promise<InventoryItem[]>;
  findBySku(sku: string): Promise<InventoryItem | null>;
  findByIds(ids: string[]): Promise<InventoryItem[]>;
  create(input: CreateInventoryItemInput): Promise<InventoryItem>;
  /** Returns false when the item does not have enough stock. */
  decrementStock(id: string, quantity: number): Promise<boolean>;
}

export interface IInventoryService {
  reserveStock(items: StockReservation[]): Promise<void>;
}
