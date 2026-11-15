const roundMoney = (value: number): number => Math.round(value * 100) / 100;
import {
  orderItemInvalid,
  resolveLineModifiers,
  type ModifierMenuGroup,
  type ModifierMenuItem,
  type ResolvedModifiers,
  type SubmittedModifiers,
} from './pricing-order-modifier-validation';
import { appliedLineDiscount, type AppliedLineDiscount, type LineDiscount } from './pricing-line-discount';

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
  /** The FSSAI food mark (`true` veg, `false` non-veg); display only, never priced (CQ-20). */
  isVegetarian?: boolean | null;
  isCombo?: boolean;
  comboComponents?: { menuItemId: string; name?: string; quantity: number }[];
  /**
   * TAX-2: maximum retail price per unit, inclusive of all taxes (Legal
   * Metrology (Packaged Commodities) Rules 2011, r.2(m), r.18). Absent/null
   * = no MRP.
   */
  mrp?: number | string | null;
  /**
   * CAT-9: the axes the item's variants are told apart by (`size`, `colour`),
   * in display order. Absent = no variants.
   */
  variantAxes?: ReadonlyArray<PricingVariantAxis> | null;
  /**
   * CAT-9: the item's variants (a SKU each: its own price, MRP, stock and
   * barcode). An item with variants is sold only by variant: a line must
   * name one (`variant_required`).
   */
  variants?: ReadonlyArray<PricingMenuVariant> | null;
}

/** CAT-9: one axis of an item's variants. */
export interface PricingVariantAxis {
  key: string;
  label?: string;
}

/** CAT-9: one variant of an item, as `GET …/menu` and the price book carry it. */
export interface PricingMenuVariant {
  id: string;
  /** Axis key → value (`{ size: 'M', colour: 'Navy' }`). */
  values?: Readonly<Record<string, string>> | null;
  /** Absolute unit price; absent/null = the item's price. */
  price?: number | string | null;
  /** Per-unit MRP; absent/null = the item's MRP. */
  mrp?: number | string | null;
  /** NULL/absent = available. */
  isAvailable?: boolean | null;
  sku?: string | null;
  barcode?: string | null;
}

/** CAT-9: what a priced line records of its variant (display and history). */
export interface PricedVariant {
  id: string;
  /** The values in axis order, e.g. `M / Navy`. */
  label: string;
  sku?: string;
}

/**
 * CAT-9: a variant's label: its values in the item's axis order (then any
 * value of an axis the item no longer lists), joined with ` / `.
 */
export function variantLabel(
  item: Pick<PricingMenuItem, 'variantAxes'>,
  variant: Pick<PricingMenuVariant, 'values' | 'id'>,
): string {
  const values = variant.values ?? {};
  const axes = (item.variantAxes ?? []).map((a) => a.key);
  const keys = [...axes, ...Object.keys(values).filter((k) => !axes.includes(k)).sort()];
  const parts = keys.map((k) => values[k]).filter((v): v is string => typeof v === 'string' && v !== '');
  return parts.length ? parts.join(' / ') : variant.id;
}

/** CAT-9: whether the item is sold only by variant. */
export function hasVariants(item: Pick<PricingMenuItem, 'variants'> | null | undefined): boolean {
  return !!item?.variants && item.variants.length > 0;
}

/**
 * CAT-9: the unit price a variant sells at: its own price, else the item's.
 * `itemPrice` is the item's effective price (an outlet override applied).
 */
export function variantUnitPrice(
  variant: Pick<PricingMenuVariant, 'price'> | null | undefined,
  itemPrice: number | string,
): number {
  const own = variant?.price;
  if (own !== null && own !== undefined && own !== '') {
    const n = Number(own);
    if (Number.isFinite(n)) return n;
  }
  return Number(itemPrice);
}

/**
 * TAX-2 + CAT-9: the MRP that caps a priced line: its variant's own MRP,
 * else the item's.
 */
export function pricedLineMrp(line: {
  menuItem: Pick<PricingMenuItem, 'mrp' | 'variants'>;
  variant?: Pick<PricedVariant, 'id'>;
}): number | string | null | undefined {
  if (line.variant) {
    const v = line.menuItem.variants?.find((x) => x.id === line.variant!.id);
    if (v && v.mrp !== null && v.mrp !== undefined && v.mrp !== '') return v.mrp;
  }
  return line.menuItem.mrp;
}

/**
 * CQ-16: the per-unit MRP a sold line keeps (`OrderItem.mrp`), so the bill
 * can print "MRP" and "You saved" as at the sale, whatever the catalogue says
 * later. Undefined when the line has no (or a non-positive) MRP.
 */
export function lineMrpSnapshot(
  mrp: number | string | null | undefined,
): number | undefined {
  const n = Number(mrp ?? NaN);
  if (mrp === "" || !(n > 0)) return undefined;
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : undefined;
}

/**
 * CQ-16 (retail "You saved"): what a line saved against its MRP, per the
 * bill: `mrp × quantity − the line's charged total` when the MRP is higher,
 * else 0. Only a tax-inclusive line compares (the MRP includes tax; a
 * tax-exclusive price doesn't), and only with an MRP kept at the sale.
 */
export function lineMrpSaving(line: {
  mrp?: number | null;
  quantity: number;
  totalPrice: number;
  taxInclusive: boolean;
}): number {
  if (!line.taxInclusive) return 0;
  const saved = (line.mrp ?? 0) * line.quantity - line.totalPrice;
  return saved > 0.004 ? Math.round(saved * 100) / 100 : 0;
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
  /** CAT-9: the variant sold (required when the item has variants). */
  variantId?: string | null;
  /**
   * RX-20: a discount on this line, before the order discount and the tax
   * (`pricing-line-discount.ts`). Absent = none.
   */
  discount?: LineDiscount | null;
  /**
   * RX-20: who sold this line (a team member's user id), when it isn't the
   * order's salesperson. Display and commission only; never priced.
   */
  soldBy?: string | null;
}

export interface PricedLine {
  menuItem: PricingMenuItem;
  name: string;
  quantity: number;
  /** The item's (CAT-9: its variant's) menu price, per unit. */
  basePrice: number;
  /** Menu price of the chosen options, per unit. */
  modifierUnitPrice: number;
  /** (basePrice + modifierUnitPrice) × quantity, rounded to 2 dp. */
  totalPrice: number;
  modifiers?: ResolvedModifiers;
  /** CAT-9: the variant sold. */
  variant?: PricedVariant;
  /** RX-20: the line's discount and what it takes off `totalPrice`. */
  lineDiscount?: AppliedLineDiscount;
  /** RX-20: who sold the line (user id), as submitted. */
  soldBy?: string;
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
    // CAT-9: a component sold by variant can't be part of a combo (no size
    // or colour would be chosen, and its per-variant stock never moves).
    if (!found || found.isAvailable === false || hasVariants(found)) {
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
    const variant = resolveVariant(menuItem, line, lineIndex, options.allowUnavailable);
    const price = variantUnitPrice(variant, menuItem.price);
    if (
      line.basePrice !== undefined &&
      line.basePrice !== null &&
      !(Math.abs(Number(line.basePrice) - price) <= PRICE_EPSILON)
    ) {
      throw orderItemInvalid(
        `Price mismatch for "${menuItem.name}": submitted ${line.basePrice}, actual ${price}`,
        {
          reason: 'item_price_changed',
          lineIndex,
          menuItemId: menuItem.id,
          ...(variant && { variantId: variant.id }),
        },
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
    const priced: PricedVariant | undefined = variant && {
      id: variant.id,
      label: variantLabel(menuItem, variant),
      ...(variant.sku && { sku: variant.sku }),
    };
    const totalPrice = roundMoney((price + resolved.unitPrice) * line.quantity);
    const lineDiscount = appliedLineDiscount(totalPrice, line.discount);
    return {
      menuItem,
      name: priced ? `${menuItem.name} · ${priced.label}` : menuItem.name,
      quantity: line.quantity,
      basePrice: price,
      modifierUnitPrice: resolved.unitPrice,
      totalPrice,
      ...(resolved.modifiers && { modifiers: resolved.modifiers }),
      ...(priced && { variant: priced }),
      // RX-20: never priced into `totalPrice` (the gross line); `priceOrder`
      // takes it off before the order discount and the tax.
      ...(lineDiscount && { lineDiscount }),
      ...(typeof line.soldBy === 'string' && line.soldBy !== '' && { soldBy: line.soldBy }),
    };
  });
}

/**
 * CAT-9: the variant a line sells. An item with variants is sold only by
 * variant: no `variantId` is `variant_required` (an old till that still
 * shows the item can't sell it at the item price), one the item doesn't
 * have is `variant_unknown`, one switched off `variant_unavailable` (unless
 * `allowUnavailable`). A `variantId` on an item without variants is
 * `variant_unknown`: never priced as something it isn't.
 */
function resolveVariant(
  menuItem: PricingMenuItem,
  line: SubmittedLine,
  lineIndex: number,
  allowUnavailable?: boolean,
): PricingMenuVariant | undefined {
  const variantId =
    typeof line.variantId === 'string' && line.variantId !== '' ? line.variantId : undefined;
  if (!hasVariants(menuItem)) {
    if (variantId === undefined) return undefined;
    throw orderItemInvalid(`"${menuItem.name}" has no variant ${variantId}`, {
      reason: 'variant_unknown',
      lineIndex,
      menuItemId: menuItem.id,
      variantId,
    });
  }
  if (variantId === undefined) {
    throw orderItemInvalid(`Choose a variant of "${menuItem.name}"`, {
      reason: 'variant_required',
      lineIndex,
      menuItemId: menuItem.id,
    });
  }
  const variant = menuItem.variants!.find((v) => v.id === variantId);
  if (!variant) {
    throw orderItemInvalid(`"${menuItem.name}" has no variant ${variantId}`, {
      reason: 'variant_unknown',
      lineIndex,
      menuItemId: menuItem.id,
      variantId,
    });
  }
  if (variant.isAvailable === false && !allowUnavailable) {
    throw orderItemInvalid(
      `"${menuItem.name} · ${variantLabel(menuItem, variant)}" is currently unavailable`,
      { reason: 'variant_unavailable', lineIndex, menuItemId: menuItem.id, variantId },
    );
  }
  return variant;
}
