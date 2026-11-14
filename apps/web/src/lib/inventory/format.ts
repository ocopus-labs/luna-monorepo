import {
  INVENTORY_CATEGORIES,
  inventoryCategoriesFor,
  type StockStatus,
  type Vertical,
} from '@ocopus/domain/browser';
import type { BadgeTone } from '@ocopus/ui';
import type { StockMovementRow } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import {
  categoryWord,
  kindWord,
  movementKindLabel,
  stockReasonLabel,
  stockStatusWord,
} from './labels';

/**
 * Words for the stock screens (inventory-brief §5.1). Never colour alone.
 * Every helper translates when called: call it in markup or a `$derived`.
 */

export const categoryLabel = (c: string) => categoryWord(c);

/**
 * The category picker's options for the business's vertical (CQ-17b: no
 * seafood for a clothing shop), plus any value already saved (`keep`), in
 * the current language.
 */
export const categoryOptions = (vertical: Vertical, keep: readonly string[] = []) =>
  inventoryCategoriesFor(vertical, keep).map((c) => ({ value: c, label: categoryLabel(c) }));

/** Whether a `?category=` value is a known category. */
export const isCategory = (c: string) => (INVENTORY_CATEGORIES as readonly string[]).includes(c);

export const kindLabel = (k: string) => kindWord(k);

export interface StatusView {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly hint?: string;
}

export function stockStatus(status: StockStatus | string, trackStock = true): StatusView {
  if (!trackStock) return { label: m.inv_status_not_tracked(), tone: 'neutral' };
  const label = stockStatusWord(status);
  switch (status) {
    case 'in_stock':
      return { label, tone: 'success' };
    case 'low_stock':
      return { label, tone: 'warning' };
    case 'count_needed':
      return { label, tone: 'destructive', hint: m.inv_status_count_needed_hint() };
    default:
      return { label, tone: 'destructive' };
  }
}

/** "Sale · Order 1042 · 2 lines", "Waste · Spoiled", "Returned · void before prep". */
export function movementWhat(mv: StockMovementRow): string {
  const kind = movementKindLabel(mv.kind);
  const parts: string[] = [
    mv.reasonCode === 'void_after_prep' ? m.inv_reason_void_after_prep() : kind,
  ];
  if (mv.orderNumber) parts.push(m.inv_move_order({ number: mv.orderNumber }));
  if (mv.lineCount > 1) parts.push(m.inv_move_lines({ count: mv.lineCount }));
  // "Received · PO-0001", "Used in prep · Makhani gravy" (ledger reasons).
  const ref = movementRef(mv);
  if (ref) parts.push(ref);
  if (mv.reasonCode && mv.reasonCode !== 'void_after_prep') parts.push(reasonLabel(mv.reasonCode));
  if (mv.stockOverride) parts.push(m.inv_move_sold_over_stock());
  return parts.join(' · ');
}

export const reasonLabel = (code: string) => stockReasonLabel(code);

/** The PO or prep item a receive / production row names, from its ledger reason. */
export function movementRef(m: Pick<StockMovementRow, 'kind' | 'note'>): string | null {
  if (!m.note) return null;
  if (m.kind === 'receive') return /^Received on (.+)$/.exec(m.note)?.[1] ?? null;
  if (m.kind === 'production_out') return /^Used for (.+)$/.exec(m.note)?.[1] ?? null;
  return null;
}

/** The quick stock dialogs (§5.1). */
export type MovementKind = 'add' | 'waste' | 'adjust';
