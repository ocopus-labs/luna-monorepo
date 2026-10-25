import { MAX_RECIPE_DEPTH, type RecipeMode } from '@ocopus/domain';
import {
  dec,
  grossForYield,
  ZERO,
  type Decimal,
  type DecimalLike,
} from './units';

/**
 * What one unit of an order line takes from stock (inventory-brief §6.3,
 * BE-INV-04, D7). Pure: the caller loads the recipes and the menu.
 *
 * - The item's **base** recipe, unless a chosen option **replaces** it.
 * - × every chosen option's **scale** factor (Large ×1.5).
 * - + every chosen option's **add** lines (Extra cheese +20 g).
 * - Each line gross by its yield (100 g usable at 90 % → 111.111 g).
 * - A combo without its own recipe uses its components' recipes × component
 *   quantity, nested up to {@link MAX_RECIPE_DEPTH} levels (options apply to
 *   the line's own item only).
 * - Ingredients that don't track stock are left out (they still cost).
 *
 * Quantities are per ONE unit of the line and unrounded; the ledger rounds
 * each row to 0.001 base (§9.5).
 */

export interface RecipeLineInput {
  inventoryItemId: string;
  /** Net per portion, base units. */
  qtyBase: DecimalLike;
  /** Effective yield %: the line's override, else the ingredient's. */
  yieldPct: DecimalLike;
  /** `inventory_items.track_stock`; false = costed, never moved. */
  trackStock: boolean;
}

export interface RecipeInput {
  id: string;
  version: number;
  mode: RecipeMode;
  scaleFactor?: DecimalLike | null;
  lines: readonly RecipeLineInput[];
}

/** Recipe lookups for one business. */
export interface RecipeBook {
  /** The base recipe of a catalog item. */
  base(menuItemId: string): RecipeInput | undefined;
  /** The recipe of an option chosen on an item: item-own first, else library. */
  option(menuItemId: string, optionId: string): RecipeInput | undefined;
}

export interface ConsumptionMenuItem {
  id: string;
  isCombo?: boolean;
  comboComponents?: ReadonlyArray<{ menuItemId: string; quantity: number }>;
}

export interface ConsumptionLine {
  menuItemId?: string | null;
  /** Chosen option ids (size, spice level, add-ons), in that order. */
  optionIds?: readonly string[];
}

/** Per-unit draw on one ingredient. */
export interface ConsumptionPart {
  inventoryItemId: string;
  /** Gross base units per one unit of the line (unrounded). */
  qtyBase: Decimal;
  /** The base (or replacing) recipe the draw came from. */
  recipeId: string | null;
  recipeVersion: number | null;
}

/**
 * The option ids a resolved order line carries. CAT-9: a variant is linked to
 * its stock like an option (`Recipe{ownerType:'catalog_option', optionId:
 * variantId}`, usually a `replace` recipe of 1 pc of the variant's own stock
 * item), so the line's `variantId` comes first.
 */
export function optionIdsOf(modifiers: unknown, variantId?: unknown): string[] {
  const m = (modifiers ?? {}) as {
    size?: { id?: unknown } | null;
    spiceLevel?: { id?: unknown } | null;
    addOns?: Array<{ id?: unknown }> | null;
  };
  const ids: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v) ids.push(v);
  };
  push(variantId);
  push(m.size?.id);
  push(m.spiceLevel?.id);
  for (const a of m.addOns ?? []) push(a?.id);
  return ids;
}

export function consumptionPerUnit(
  line: ConsumptionLine,
  menuItems: ReadonlyMap<string, ConsumptionMenuItem>,
  book: RecipeBook,
): ConsumptionPart[] {
  if (!line.menuItemId) return [];
  const acc = new Map<string, ConsumptionPart>();
  const addPart = (
    inventoryItemId: string,
    qty: Decimal,
    recipe: { id: string; version: number } | null,
  ) => {
    if (qty.lte(0)) return;
    const prev = acc.get(inventoryItemId);
    if (prev) {
      prev.qtyBase = prev.qtyBase.add(qty);
      return;
    }
    acc.set(inventoryItemId, {
      inventoryItemId,
      qtyBase: qty,
      recipeId: recipe?.id ?? null,
      recipeVersion: recipe?.version ?? null,
    });
  };
  const addLines = (
    recipe: RecipeInput,
    multiplier: Decimal,
    attribution: RecipeInput,
  ) => {
    for (const l of recipe.lines) {
      if (!l.trackStock) continue;
      addPart(
        l.inventoryItemId,
        grossForYield(l.qtyBase, l.yieldPct).mul(multiplier),
        attribution,
      );
    }
  };

  const walk = (
    itemId: string,
    multiplier: Decimal,
    optionIds: readonly string[],
    depth: number,
  ) => {
    const options = optionIds
      .map((id) => book.option(itemId, id))
      .filter((r): r is RecipeInput => !!r);
    const replacing = options.find((r) => r.mode === 'replace');
    const base = replacing ?? book.base(itemId);
    const scale = options
      .filter((r) => r.mode === 'scale' && r.scaleFactor != null)
      .reduce((f, r) => f.mul(dec(r.scaleFactor)), dec(1));

    if (base) {
      addLines(base, multiplier.mul(scale), base);
    } else {
      const item = menuItems.get(itemId);
      if (item?.isCombo && depth < MAX_RECIPE_DEPTH) {
        for (const c of item.comboComponents ?? []) {
          const q = dec(Number(c.quantity) > 0 ? c.quantity : 1);
          walk(c.menuItemId, multiplier.mul(q), [], depth + 1);
        }
      }
    }
    // Add-on lines never scale with the size: "Extra cheese" is 20 g on a
    // Regular and on a Large.
    for (const r of options) {
      if (r.mode === 'add') addLines(r, multiplier, base ?? r);
    }
  };

  walk(line.menuItemId, dec(1), line.optionIds ?? [], 0);
  return [...acc.values()].filter((p) => p.qtyBase.gt(ZERO));
}
