import {
  INVENTORY_CATEGORIES,
  INVENTORY_KIND_LABELS,
  RECEIVE_REASON_LABELS,
  STOCK_MOVEMENT_LABELS,
  STOCK_REASON_LABELS,
  STOCK_STATUS_LABELS,
  type InventoryKind,
  type StockStatus,
} from '@ocopus/domain/browser';
import type { BadgeTone } from '@ocopus/ui';
import type { StockMovementRow } from '@ocopus/client-core';

/** Words for the stock screens (inventory-brief §5.1). Never colour alone. */

export const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  raw_materials: 'Raw materials',
  beverages: 'Beverages',
  dairy: 'Dairy',
  meat: 'Meat',
  seafood: 'Seafood',
  vegetables: 'Vegetables',
  fruits: 'Fruits',
  spices: 'Spices',
  condiments: 'Condiments',
  packaging: 'Packaging',
  cleaning: 'Cleaning',
  equipment: 'Equipment',
  retail: 'Retail products',
  professional: 'Professional use',
  consumables: 'Consumables',
  other: 'Other',
};

export const categoryLabel = (c: string) => CATEGORY_LABELS[c] ?? c;

export const CATEGORY_OPTIONS = INVENTORY_CATEGORIES.map((c) => ({
  value: c,
  label: categoryLabel(c),
}));

export const kindLabel = (k: string) => INVENTORY_KIND_LABELS[k as InventoryKind]?.label ?? k;

export interface StatusView {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly hint?: string;
}

export function stockStatus(status: StockStatus | string, trackStock = true): StatusView {
  if (!trackStock) return { label: 'Not tracked', tone: 'neutral' };
  const label = STOCK_STATUS_LABELS[status as StockStatus] ?? status;
  switch (status) {
    case 'in_stock':
      return { label, tone: 'success' };
    case 'low_stock':
      return { label, tone: 'warning' };
    case 'count_needed':
      return {
        label,
        tone: 'destructive',
        hint: 'Sales used more than the last count. Count it to correct.',
      };
    default:
      return { label, tone: 'destructive' };
  }
}

/** "Sale · Order 1042 · 2 lines", "Waste · Spoiled", "Returned · void before prep". */
export function movementWhat(m: StockMovementRow): string {
  const kind = STOCK_MOVEMENT_LABELS[m.kind] ?? m.kind;
  const parts: string[] = [m.reasonCode === 'void_after_prep' ? 'Void after prep' : kind];
  if (m.orderNumber) parts.push(`Order ${m.orderNumber}`);
  if (m.lineCount > 1) parts.push(`${m.lineCount} lines`);
  // "Received · PO-0001", "Used in prep · Makhani gravy" (ledger reasons).
  const ref = movementRef(m);
  if (ref) parts.push(ref);
  if (m.reasonCode && m.reasonCode !== 'void_after_prep') parts.push(reasonLabel(m.reasonCode));
  if (m.stockOverride) parts.push('sold over stock');
  return parts.join(' · ');
}

export const reasonLabel = (code: string) =>
  STOCK_REASON_LABELS[code] ?? RECEIVE_REASON_LABELS[code] ?? code;

/** The PO or prep item a receive / production row names, from its ledger reason. */
export function movementRef(m: Pick<StockMovementRow, 'kind' | 'note'>): string | null {
  if (!m.note) return null;
  if (m.kind === 'receive') return /^Received on (.+)$/.exec(m.note)?.[1] ?? null;
  if (m.kind === 'production_out') return /^Used for (.+)$/.exec(m.note)?.[1] ?? null;
  return null;
}

/** The quick stock dialogs (§5.1). */
export type MovementKind = 'add' | 'waste' | 'adjust';
