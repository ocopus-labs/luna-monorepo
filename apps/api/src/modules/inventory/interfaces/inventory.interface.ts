import { InventoryItem as PrismaInventoryItem } from '@prisma/client';

export type InventoryItem = PrismaInventoryItem;

import type { StockTransactionType } from '@ocopus/domain';

// Inventory vocabularies live in @ocopus/domain.
export {
  INVENTORY_STATUSES,
  STOCK_TRANSACTION_TYPES as TRANSACTION_TYPES,
  INVENTORY_UNITS,
  INVENTORY_CATEGORIES,
  type InventoryStatus,
  type StockTransactionType as TransactionType,
  type InventoryUnit,
  type InventoryCategory,
} from '@ocopus/domain';

type TransactionType = StockTransactionType;

export interface InventoryTransaction {
  id: string;
  type: TransactionType;
  quantity: number;
  previousStock: number;
  newStock: number;
  reason?: string;
  reference?: string;
  performedBy: string;
  performedAt: string;
}

export interface LinkedMenuItem {
  menuItemId: string;
  itemName: string;
  quantityUsed: number;
  unit: string;
}

export interface InventoryAlert {
  type: 'low_stock' | 'expiry_warning' | 'out_of_stock';
  message: string;
  createdAt: string;
  acknowledged: boolean;
  acknowledgedBy?: string;
  acknowledgedAt?: string;
}
