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
  /**
   * Decrements every item that has enough stock in one operation and returns
   * the ids that were decremented. Fewer ids than items means the caller must
   * roll back (missing item or insufficient stock).
   */
  decrementStock(items: StockReservation[]): Promise<string[]>;
  /** Adds the quantities back in one operation and returns the ids that were updated. */
  incrementStock(items: StockReservation[]): Promise<string[]>;
}

export interface IInventoryService {
  reserveStock(items: StockReservation[]): Promise<void>;
  /** Returns reserved stock (order cancellation); atomic like reserveStock. */
  releaseStock(items: StockReservation[]): Promise<void>;
}
