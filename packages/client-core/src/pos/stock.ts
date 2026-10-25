import { m } from '@ocopus/i18n/messages';
import type { CatalogStockStateRow } from '../inventory/api';
import type { PosCart } from './cart';
import type { LineChoices } from './choices';
import type { PosItem } from './model';

/**
 * Stock at the till (inventory-brief §5.3, D5). Stock is advisory to staff:
 * a dish that stock says is out can still be sold, after a confirm, and the
 * line then carries `stockOverride` (audited on the line and its ledger
 * rows). The server is the gate: it answers 409 `ITEM_OUT_OF_STOCK` with
 * `overridable: true` for a line that is out and not overridden.
 */

export type StockStates = ReadonlyMap<string, CatalogStockStateRow>;

const key = (menuItemId: string, optionId = '') => `${menuItemId}\u0000${optionId}`;

/** The dish's own state (`ok` when stock doesn't gate it). */
export function dishStock(states: StockStates, itemId: string): CatalogStockStateRow | null {
  return states.get(key(itemId)) ?? null;
}

/** An option's state: the item's own option first, then the library option. */
export function optionStock(
  states: StockStates,
  itemId: string,
  optionId: string,
): CatalogStockStateRow | null {
  return states.get(key(itemId, optionId)) ?? states.get(key('', optionId)) ?? null;
}

/** The option ids a line's choices carry. */
export function choiceOptionIds(choices: LineChoices): string[] {
  return [
    // CAT-9: a variant's stock state is keyed like an option's.
    ...(choices.variantId ? [choices.variantId] : []),
    ...(choices.sizeId ? [choices.sizeId] : []),
    ...(choices.spiceLevelId ? [choices.spiceLevelId] : []),
    ...choices.addOnIds,
    ...Object.values(choices.groups).flat(),
  ];
}

/**
 * What makes this line out, in words for the confirm ("Paneer Tikka",
 * "Large on Margherita"), or null when stock allows it.
 */
export function outReason(states: StockStates, item: PosItem, choices: LineChoices): string | null {
  if (dishStock(states, item.id)?.state === 'out') return item.name;
  const options = [
    ...item.sizes,
    ...item.spiceLevels,
    ...item.addOns,
    ...item.groups.flatMap((g) => g.options),
    ...(item.variants ?? []).map((v) => ({ id: v.id, name: v.label })),
  ];
  for (const id of choiceOptionIds(choices)) {
    if (optionStock(states, item.id, id)?.state === 'out') {
      const name = options.find((o) => o.id === id)?.name ?? m.pos_stock_an_option();
      return m.pos_stock_option_on({ option: name, item: item.name });
    }
  }
  return null;
}

/** "Out · stock", "5 left", or null, for a tile. */
export function tileStock(
  states: StockStates,
  itemId: string,
): { tone: 'out' | 'low'; text: string } | null {
  const s = dishStock(states, itemId);
  if (!s) return null;
  if (s.state === 'out') return { tone: 'out', text: m.pos_stock_tile_out() };
  if (s.state === 'low' && s.portions !== null) {
    return { tone: 'low', text: m.pos_stock_tile_left({ count: s.portions }) };
  }
  return null;
}

/** Mark lines as sold over an out state (`stockOverride`). */
export function overrideLines(cart: PosCart, lineIds: readonly string[]): PosCart {
  if (!lineIds.length) return cart;
  return {
    ...cart,
    lines: cart.lines.map((l) => (lineIds.includes(l.lineId) ? { ...l, stockOverride: true } : l)),
  };
}

export interface StockOutError {
  lineIndex: number | null;
  menuItemId: string | null;
  optionId: string | null;
  overridable: boolean;
}

/** `ITEM_OUT_OF_STOCK` details, or null for any other error. */
export function stockOutFrom(code: string | undefined, details: unknown): StockOutError | null {
  if (code !== 'ITEM_OUT_OF_STOCK' || !details || typeof details !== 'object') return null;
  const d = details as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    lineIndex: typeof d.lineIndex === 'number' ? d.lineIndex : null,
    menuItemId: s(d.menuItemId),
    optionId: s(d.optionId),
    overridable: d.overridable === true,
  };
}

/** Apply a `catalog:stock_state` change list to the cached states. */
export function patchStockStates(
  rows: readonly CatalogStockStateRow[] | undefined,
  changes: readonly CatalogStockStateRow[],
): CatalogStockStateRow[] {
  const map = new Map((rows ?? []).map((r) => [key(r.menuItemId, r.optionId), r]));
  for (const c of changes) {
    if (c.state === 'ok' && c.portions === null) map.delete(key(c.menuItemId, c.optionId));
    else map.set(key(c.menuItemId, c.optionId), c);
  }
  return [...map.values()];
}
