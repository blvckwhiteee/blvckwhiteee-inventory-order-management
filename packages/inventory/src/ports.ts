import type { CreateInventoryItemInput, InventoryItem, StockReservation } from './types';

export interface CatalogPageRequest {
  after?: string;
  limit: number;
}

export interface InventoryRepository {
  findPage(request: CatalogPageRequest): Promise<InventoryItem[]>;
  findBySku(sku: string): Promise<InventoryItem | null>;
  findByIds(ids: string[]): Promise<InventoryItem[]>;
  create(input: CreateInventoryItemInput): Promise<InventoryItem>;
  decrementStock(items: StockReservation[]): Promise<string[]>;
  incrementStock(items: StockReservation[]): Promise<string[]>;
}

export interface TransactionManager {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export type InventoryRole = 'STAFF';

export interface AccessPolicy {
  requireRole(role: InventoryRole): Promise<unknown>;
}

export type LogFields = Record<string, unknown>;

export interface InventoryLogger {
  debug(fields: LogFields, message: string): void;
  info(fields: LogFields, message: string): void;
  warn(fields: LogFields, message: string): void;
}

export interface InventoryDependencies {
  repository: InventoryRepository;
  transactions: TransactionManager;
  access: AccessPolicy;
  logger: InventoryLogger;
}
