const roundMoney = (value: number): number => Math.round(value * 100) / 100;
import {
  orderItemInvalid,
  resolveLineModifiers,
  type ModifierMenuGroup,
  type ModifierMenuItem,
  type ResolvedModifiers,
  type SubmittedModifiers,
} from './pricing-order-modifier-validation';

/**
 * Server-side pricing of the lines a staff member submits (POS create, quote
 * and add-items). Everything charged comes from the menu: the item's price
 * and name, each option's price and name. The submitted `basePrice` and
 * option prices are staleness checks only (a mismatch is a 400, never a
 * silent re-price), so a stale cart fails loudly and a tampered one can't
 * lower the bill.
 */

export interface PricingMenuItem extends ModifierMenuItem {
  id: string;
  name: string;
  price: number;
  isAvailable?: boolean;
  categoryId?: string;
  /** Own kitchen setting; absent/null = the category's (ready to serve). */
  requiresKitchen?: boolean | null;
  isCombo?: boolean;
  comboComponents?: { menuItemId: string; name?: string; quantity: number }[];
  /**
   * TAX-2: maximum retail price per unit, inclusive of all taxes (Legal
   * Metrology (Packaged Commodities) Rules 2011, r.2(m), r.18). Absent/null
   * = no MRP.
   */
  mrp?: number | string | null;
}

/**
 * TAX-2: whether a per-unit selling price breaks the item's MRP. The MRP is
 * a ceiling ("no retail dealer … shall make any sale … at a price exceeding
 * the retail sale price", r.18(2)), so equal is fine and a paisa over is
 * not. No (or a non-positive) MRP never refuses.
 */
export function priceAboveMrp(
  unitPrice: number,
  mrp: number | string | null | undefined,
): boolean {
  if (mrp === null || mrp === undefined || mrp === '') return false;
  const cap = Number(mrp);
  if (!Number.isFinite(cap) || !(cap > 0)) return false;
  return roundMoney(Number(unitPrice) || 0) > roundMoney(cap);
}

/**
 * TAX-2: refuse a line sold at the tag (tax-inclusive) above its MRP. The cap
 * applies to tax-inclusive lines only: the MRP is a tax-inclusive price, so
 * only there is the selling price the figure the MRP caps; a tax-exclusive
 * menu (a restaurant's, which may charge above MRP for what it serves on the
 * premises) is never refused. Throws `ORDER_ITEM_INVALID` `price_above_mrp`.
 * The server checks it on online sales (POS create / quote / add items,
 * guest carts); a device never refuses, and a sale already taken offline is
 * not refused at sync.
 */
export function assertLineWithinMrp(
  line: {
    menuItemId: string;
    name: string;
    /** Item + options, per unit. */
    unitPrice: number;
    lineIndex?: number;
  },
  mrp: number | string | null | undefined,
  taxInclusive: boolean | undefined,
): void {
  if (taxInclusive !== true) return;
  const unitPrice = roundMoney(Number(line.unitPrice) || 0);
  if (!priceAboveMrp(unitPrice, mrp)) return;
  const cap = roundMoney(Number(mrp));
  throw orderItemInvalid(
    `"${line.name}" is priced at ${unitPrice}, above its MRP of ${cap}`,
    {
      reason: 'price_above_mrp',
      ...(line.lineIndex !== undefined && { lineIndex: line.lineIndex }),
      menuItemId: line.menuItemId,
      mrp: cap,
      unitPrice,
    },
  );
}

export interface PricingMenu {
  items: ReadonlyArray<PricingMenuItem>;
  modifierGroups?: ReadonlyArray<ModifierMenuGroup> | null;
}

export interface SubmittedLine {
  menuItemId: string;
  name?: string;
  quantity: number;
  basePrice?: number;
  modifiers?: SubmittedModifiers | null;
}

export interface PricedLine {
  menuItem: PricingMenuItem;
  name: string;
  quantity: number;
  /** The item's menu price, per unit. */
  basePrice: number;
  /** Menu price of the chosen options, per unit. */
  modifierUnitPrice: number;
  /** (basePrice + modifierUnitPrice) × quantity, rounded to 2 dp. */
  totalPrice: number;
  modifiers?: ResolvedModifiers;
}

const PRICE_EPSILON = 0.005;

/**
 * A combo can only be sold while every component is on the menu and
 * available: selling a meal whose fries are 86'd promises food the kitchen
 * can't make. `allowUnavailable` (an appointment checkout invoicing work
 * already done) skips the check: what was performed stays billable even if a
 * component has since been 86'd or removed.
 */
export function assertComboSellable(
  menuItem: PricingMenuItem,
  itemsById: ReadonlyMap<string, PricingMenuItem>,
  lineIndex?: number,
  allowUnavailable = false,
): void {
  if (allowUnavailable) return;
  if (!menuItem.isCombo || !menuItem.comboComponents?.length) return;
  for (const component of menuItem.comboComponents) {
    const found = itemsById.get(component.menuItemId);
    if (!found || found.isAvailable === false) {
      throw orderItemInvalid(
        `"${menuItem.name}" can't be ordered: its component "${found?.name ?? component.name ?? component.menuItemId}" is unavailable`,
        {
          reason: 'combo_component_unavailable',
          lineIndex,
          menuItemId: menuItem.id,
        },
      );
    }
  }
}

/**
 * Price each submitted line from the menu. Throws a 400 `ORDER_ITEM_INVALID`
 * when an item is unknown, unavailable (unless `allowUnavailable`), priced
 * differently than submitted, a combo with a missing/unavailable component,
 * or carries modifiers that break the option contract.
 */
export function priceSubmittedLines(
  menu: PricingMenu,
  lines: ReadonlyArray<SubmittedLine>,
  options: { allowUnavailable?: boolean } = {},
): PricedLine[] {
  const itemsById = new Map(menu.items.map((mi) => [mi.id, mi]));
  return lines.map((line, lineIndex) => {
    const menuItem = itemsById.get(line.menuItemId);
    if (!menuItem) {
      throw orderItemInvalid(
        `Menu item "${line.name ?? line.menuItemId}" (${line.menuItemId}) not found`,
        { reason: 'item_not_found', lineIndex, menuItemId: line.menuItemId },
      );
    }
    if (menuItem.isAvailable === false && !options.allowUnavailable) {
      throw orderItemInvalid(
        `Menu item "${menuItem.name}" is currently unavailable`,
        { reason: 'item_unavailable', lineIndex, menuItemId: menuItem.id },
      );
    }
    const price = Number(menuItem.price);
    if (
      line.basePrice !== undefined &&
      line.basePrice !== null &&
      !(Math.abs(Number(line.basePrice) - price) <= PRICE_EPSILON)
    ) {
      throw orderItemInvalid(
        `Price mismatch for "${menuItem.name}": submitted ${line.basePrice}, actual ${price}`,
        { reason: 'item_price_changed', lineIndex, menuItemId: menuItem.id },
      );
    }
    assertComboSellable(
      menuItem,
      itemsById,
      lineIndex,
      options.allowUnavailable,
    );
    const resolved = resolveLineModifiers(
      menuItem,
      menu.modifierGroups,
      line.modifiers,
      lineIndex,
      options.allowUnavailable,
    );
    return {
      menuItem,
      name: menuItem.name,
      quantity: line.quantity,
      basePrice: price,
      modifierUnitPrice: resolved.unitPrice,
      totalPrice: roundMoney((price + resolved.unitPrice) * line.quantity),
      ...(resolved.modifiers && { modifiers: resolved.modifiers }),
    };
  });
}
