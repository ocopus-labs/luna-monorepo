import { lineFoodMark, type BusinessId } from '@ocopus/domain';
import type { Logger } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import {
  PRICING_COMBO_DEPTH,
  readPricingMenu,
  type RawDb,
} from 'src/modules/catalog';
import type { TaxService } from 'src/modules/tax';
import {
  asHttpOrderItemErrors,
  orderItemInvalid,
  resolveLineModifiers,
  type ModifierMenuGroup,
  assertComboSellable,
  type PricingMenuItem,
} from 'src/modules/order';
import {
  businessPricingSettings,
  hasVariants,
  lineTaxInfo,
  withTaxRules,
  type TaxContext,
} from '@ocopus/domain';
import { roundMoney } from 'src/lib/payments';
import type { OrderItem } from 'src/modules/order';
import {
  inventorySettingsOf,
  assertLineWithinMrp,
  menuNameTranslations,
  resolveReadyToServe,
} from '@ocopus/domain';
import { stockStateKey } from 'src/lib/inventory';
import type {
  StockAvailabilityService,
  StockStateEntry,
} from 'src/modules/inventory';

/**
 * The one way a customer cart (online storefront or QR table) becomes priced
 * order lines. The public quote and the place/checkout call the same
 * functions, so the total a customer is shown is the total they are charged
 * (PRD 06 G2, BE-02): menu prices, never the client's; each option resolved
 * against the item's own options or its attached groups (CUS-17, BE-43); the
 * per-line tax rate from the same source as POS.
 */

/** A menu JSON item as the resolvers read it (price, options, tax). */
export type CartMenuItem = PricingMenuItem & {
  taxCode?: string;
  customTaxRate?: number;
};

export interface CustomerMenuJson {
  categories?: unknown[];
  items?: CartMenuItem[];
  modifierGroups?: ModifierMenuGroup[];
}

export interface CartLineInput {
  menuItemId: string;
  name: string;
  quantity: number;
  basePrice: number;
  modifiers?: Parameters<typeof resolveLineModifiers>[2];
}

/**
 * The menu a guest cart is priced from (CAT-5, the staff path's
 * `getPricingMenu`): the cart's items with their combo components (the
 * stock walk follows them), inline and attached option groups and their
 * categories, read from the catalog rows in ONE statement. Missing,
 * archived and hidden items are absent, so `resolveCartItems` refuses them
 * exactly as over the full menu. A business with no menu gives the
 * empty menu (every line refused).
 */
export async function loadCustomerMenu(
  prisma: RawDb,
  businessId: BusinessId,
  itemIds: readonly string[],
): Promise<CustomerMenuJson> {
  const menu = await readPricingMenu(
    prisma,
    businessId,
    itemIds,
    PRICING_COMBO_DEPTH,
  );
  // The pricing menu is the wire `MenuResponse`; the resolvers read it as
  // the loose menu JSON they always did.
  return menu;
}

/** The menu item ids a cart names (what `loadCustomerMenu` reads). */
export const cartItemIds = (lines: readonly { menuItemId: string }[]) =>
  lines.map((l) => l.menuItemId);

/**
 * Resolve each submitted line against the menu and build the order items at
 * menu prices. Throws `ORDER_ITEM_INVALID` (with `details.lineIndex`) for an
 * unknown or unavailable item, a changed base price, a combo with a missing
 * component, or any option-contract violation, so the client can flag the
 * matching cart line (ONL-FR-15).
 */
export function resolveCartItems(
  menu: CustomerMenuJson | null,
  lines: readonly CartLineInput[],
  logger?: Pick<Logger, 'warn'>,
): { orderItems: OrderItem[]; menuItemMap: Map<string, CartMenuItem> } {
  const menuItemMap = new Map<string, CartMenuItem>();
  for (const mi of menu?.items ?? []) menuItemMap.set(mi.id, mi);
  const categoryKitchen = new Map<string, { requiresKitchen?: boolean }>();
  for (const c of menu?.categories ?? []) {
    if (
      c &&
      typeof c === 'object' &&
      typeof (c as { id?: unknown }).id === 'string'
    ) {
      const cat = c as { id: string; requiresKitchen?: unknown };
      categoryKitchen.set(cat.id, {
        ...(typeof cat.requiresKitchen === 'boolean' && {
          requiresKitchen: cat.requiresKitchen,
        }),
      });
    }
  }

  const orderItems = lines.map((line, lineIndex): OrderItem => {
    const menuItem = menuItemMap.get(line.menuItemId);
    if (!menuItem) {
      throw orderItemInvalid(
        `Menu item "${line.name}" is no longer available`,
        { reason: 'item_not_found', lineIndex, menuItemId: line.menuItemId },
      );
    }
    if (menuItem.isAvailable === false) {
      throw orderItemInvalid(`"${menuItem.name}" is currently unavailable`, {
        reason: 'item_unavailable',
        lineIndex,
        menuItemId: line.menuItemId,
      });
    }
    // CAT-9: guest pages can't pick a variant yet; an item sold by variant
    // is never sold at the item price (the staff till's rule, R10).
    if (hasVariants(menuItem as PricingMenuItem)) {
      throw orderItemInvalid(`Choose a variant of "${menuItem.name}"`, {
        reason: 'variant_required',
        lineIndex,
        menuItemId: line.menuItemId,
      });
    }
    if (Math.abs(Number(menuItem.price) - Number(line.basePrice)) > 0.01) {
      logger?.warn(
        `Price mismatch for ${line.menuItemId}: client=${line.basePrice}, actual=${menuItem.price}`,
      );
      throw orderItemInvalid(
        `Price for "${menuItem.name}" has changed. Please refresh and try again.`,
        {
          reason: 'item_price_changed',
          lineIndex,
          menuItemId: line.menuItemId,
        },
      );
    }
    // Same contract as POS (CUS-17): a combo needs every component; each
    // option is the item's own or on a group attached to it (BE-43),
    // available, at its current price, within the group's rules.
    assertComboSellable(menuItem, menuItemMap, lineIndex);
    const resolved = resolveLineModifiers(
      menuItem,
      menu?.modifierGroups,
      line.modifiers,
      lineIndex,
    );
    // Ready to serve, snapshotted now. The line still waits (`pending`) with
    // the rest of the order for staff approval; accepting makes it `ready`.
    const readyToServe = resolveReadyToServe(
      menuItem,
      menuItem.categoryId ? categoryKitchen.get(menuItem.categoryId) : null,
    );
    return {
      id: uuidv4(),
      menuItemId: line.menuItemId,
      name: menuItem.name,
      // i18n PR 4: the menu's Hindi / Marathi names, for the tracker, KDS
      // and KOT. Display only: nothing below reads it.
      ...(() => {
        const translations = menuNameTranslations(
          (menuItem as { translations?: unknown }).translations,
        );
        return translations ? { translations } : {};
      })(),
      // CQ-20: the veg mark the KDS and KOT show. Display only.
      ...lineFoodMark(menuItem),
      quantity: line.quantity,
      basePrice: menuItem.price,
      // Menu prices only: the item's and each resolved option's.
      totalPrice: roundMoney(
        (Number(menuItem.price) + resolved.unitPrice) * line.quantity,
      ),
      ...(resolved.modifiers && { modifiers: resolved.modifiers }),
      status: 'pending' as const,
      ...(readyToServe && { readyToServe: true }),
      categoryId: menuItem.categoryId,
    };
  });

  return { orderItems, menuItemMap };
}

/**
 * The tax context for a business and each line's rate, written onto the
 * items. Prepared food is restaurant *service*, so the place of supply is the
 * restaurant's own location (intra-state CGST+SGST): no customer region.
 * TAX-1: the context is stamped with the regime's rate-rule set and `now`
 * (a guest order is supplied when it is placed), so every re-price reads the
 * same rules.
 */
export async function applyCartTax(
  deps: { taxService: Pick<TaxService, 'getSettings'>; logger: Logger },
  restaurant: { id: string; settings: unknown },
  orderItems: OrderItem[],
  menuItemMap: Map<string, CartMenuItem>,
  now: Date = new Date(),
): Promise<TaxContext> {
  let taxContext: TaxContext = { mode: 'flat' };
  let regimeDefaultRate = 0;
  let priceInclusion: Record<string, boolean> | null = null;
  const flatRate = businessPricingSettings(restaurant.settings).taxRate;
  try {
    const taxSettings = await deps.taxService.getSettings(restaurant.id);
    if (taxSettings.enabled) {
      taxContext = {
        mode: 'regime',
        regime: taxSettings.regime,
        regionCode: taxSettings.regionCode,
        // TAX-2: the guest pays the menu price when prices include the tax.
        ...(taxSettings.pricesIncludeTax === true && {
          pricesIncludeTax: true as const,
        }),
      };
      regimeDefaultRate = taxSettings.defaultTaxRate;
      priceInclusion = taxSettings.itemPriceInclusion ?? null;
    }
  } catch (err) {
    deps.logger.warn(`Tax calculation skipped: ${err}`);
  }
  for (const [lineIndex, item] of orderItems.entries()) {
    // Same rate source as POS: the regime when set, else settings.taxRate.
    const info = lineTaxInfo(taxContext, menuItemMap.get(item.menuItemId), {
      regimeDefaultRate,
      flatRate,
      priceInclusion,
    });
    item.taxRate = info.taxRate;
    if (info.taxCode) item.taxCode = info.taxCode;
    if (info.taxInclusive !== undefined) item.taxInclusive = info.taxInclusive;
    // TAX-2: a line sold at the tag never above its MRP, as on POS.
    asHttpOrderItemErrors(() =>
      assertLineWithinMrp(
        {
          menuItemId: item.menuItemId,
          name: item.name,
          unitPrice: item.quantity > 0 ? item.totalPrice / item.quantity : 0,
          lineIndex,
        },
        menuItemMap.get(item.menuItemId)?.mrp,
        info.taxInclusive,
      ),
    );
  }
  return withTaxRules(taxContext, now);
}

/**
 * QA P0-4: the service-charge inputs for a guest cart. The business rate is
 * passed with the order's type and `priceOrder` decides (dine-in only), so a
 * QR table order is charged exactly like a POS dine-in order and an online
 * takeaway / delivery order never is.
 */
export function cartServiceCharge(
  settings: unknown,
  orderType: 'dine_in' | 'online',
): { serviceChargeRate?: number; orderType: string } {
  const rate = businessPricingSettings(settings).serviceChargeRate;
  return { ...(rate != null && { serviceChargeRate: rate }), orderType };
}

/** The per-line echo a quote returns, in request order. */
export function quoteLines(orderItems: readonly OrderItem[]) {
  return orderItems.map((item, index) => ({
    index,
    menuItemId: item.menuItemId,
    name: item.name,
    quantity: item.quantity,
    unitPrice: roundMoney(item.totalPrice / Math.max(1, item.quantity)),
    totalPrice: item.totalPrice,
    ...(item.modifiers && { modifiers: item.modifiers }),
  }));
}

// ── Stock-based availability (auto-86, inventory-brief §5.3, D5) ───────

/** What the cart pricing needs from the inventory module. */
export interface CartStockGate {
  checkLines: StockAvailabilityService['checkLines'];
  statesFor: StockAvailabilityService['statesFor'];
}

/**
 * Refuse a cart line that is out by stock when the channel blocks (409
 * `ITEM_OUT_OF_STOCK` with `lineIndex`, `menuItemId`, `optionId`). With the
 * feature off or the channel's mode `off` (or `warn`) this passes.
 */
export async function assertCartStock(
  gate: CartStockGate | undefined,
  businessId: BusinessId,
  channel: 'qr' | 'online',
  orderItems: readonly OrderItem[],
  menuItemMap: ReadonlyMap<string, CartMenuItem>,
): Promise<void> {
  if (!gate) return;
  await gate.checkLines(
    businessId,
    channel,
    orderItems.map((item, lineIndex) => {
      const opts = [
        item.modifiers?.size,
        item.modifiers?.spiceLevel,
        ...(item.modifiers?.addOns ?? []),
      ].filter(
        (o): o is { id: string; name: string; price: number } => !!o?.id,
      );
      return {
        lineIndex,
        menuItemId: item.menuItemId,
        name: item.name,
        optionIds: opts.map((o) => o.id),
        optionNames: Object.fromEntries(opts.map((o) => [o.id, o.name])),
      };
    }),
    menuItemMap,
  );
}

/**
 * Stock states for a public menu, or null when stock doesn't affect this
 * channel (feature off, or mode `off`). `block` shows out dishes and options
 * as sold out; `warn` only flags them.
 */
export async function publicStockOf(
  gate: CartStockGate | undefined,
  restaurant: {
    id: string;
    enabledFeatures?: string[] | null;
    settings?: unknown;
  },
  channel: 'qr' | 'online',
): Promise<{ states: Map<string, StockStateEntry>; block: boolean } | null> {
  if (!gate || !restaurant.enabledFeatures?.includes('inventory')) return null;
  const mode = inventorySettingsOf(restaurant.settings).availability[channel];
  if (mode === 'off') return null;
  return {
    states: await gate.statesFor(restaurant.id),
    block: mode === 'block',
  };
}

type PublicOption = {
  id?: string;
  isAvailable?: boolean;
  [k: string]: unknown;
};

/**
 * A public menu item with stock applied: an out dish (or option) on a
 * blocking channel reads as sold out (`isAvailable: false`,
 * `soldOutReason: 'stock'`), the same treatment as a manual sold-out, which
 * always wins. `stockState` is set for `low`/`out` either way.
 */
export function withPublicStock<
  T extends {
    id: string;
    isAvailable: boolean;
    modifiers?: Record<string, unknown> | null;
    modifierGroups?: Array<{ options?: PublicOption[] }>;
  },
>(
  item: T,
  stock: { states: Map<string, StockStateEntry>; block: boolean } | null,
): T {
  if (!stock) return item;
  const s = stock.states.get(stockStateKey(item.id));
  const out: T & { stockState?: string; soldOutReason?: string } = { ...item };
  if (s && s.state !== 'ok') out.stockState = s.state;
  if (s?.state === 'out' && stock.block && out.isAvailable) {
    out.isAvailable = false;
    out.soldOutReason = 'stock';
  }
  const option = (o: PublicOption): PublicOption => {
    if (!o?.id) return o;
    const os =
      stock.states.get(stockStateKey(item.id, o.id)) ??
      stock.states.get(stockStateKey('', o.id));
    if (os?.state === 'out' && stock.block && o.isAvailable !== false) {
      return { ...o, isAvailable: false, soldOutReason: 'stock' };
    }
    return o;
  };
  if (item.modifiers) {
    const m = { ...item.modifiers } as Record<string, unknown>;
    for (const k of ['sizes', 'spiceLevels', 'addOns']) {
      if (Array.isArray(m[k])) m[k] = (m[k] as PublicOption[]).map(option);
    }
    out.modifiers = m;
  }
  if (item.modifierGroups) {
    out.modifierGroups = item.modifierGroups.map((g) => ({
      ...g,
      options: g.options?.map(option),
    }));
  }
  return out;
}

/** A finite number, else undefined (dropped from the public shape). */
function finite(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

const text = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;

function strings(v: unknown): string[] | undefined {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string')
    : undefined;
}

/** Copy only the keys whose value is defined. */
function defined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

/** A chosen option as the customer sees it: its name and price. */
function publicOption(
  o: unknown,
): { name?: string; price?: number } | undefined {
  if (!o || typeof o !== 'object') return undefined;
  const x = o as Record<string, unknown>;
  return defined({ name: text(x.name), price: finite(x.price) });
}

/**
 * Order lines as a customer sees them (tracker and place responses). An
 * **allowlist**: the name, quantity, prices, the options the guest chose and
 * the line status. Anything else on the stored line (the stock snapshot,
 * staff-only flags, ids, tax internals, cancellation notes, and whatever is
 * added to `OrderItem` later) never reaches a token holder.
 */
export function publicOrderItems(items: unknown): unknown {
  if (!Array.isArray(items)) return [];
  return items
    .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object')
    .map((line) => {
      const m =
        line.modifiers && typeof line.modifiers === 'object'
          ? (line.modifiers as Record<string, unknown>)
          : null;
      const modifiers = m
        ? defined({
            size: publicOption(m.size),
            spiceLevel: publicOption(m.spiceLevel),
            addOns: Array.isArray(m.addOns)
              ? m.addOns
                  .map(publicOption)
                  .filter((o): o is { name?: string; price?: number } => !!o)
              : undefined,
            preparation: strings(m.preparation),
            removals: strings(m.removals),
            specialInstructions: text(m.specialInstructions),
          })
        : undefined;
      return defined({
        id: text(line.id),
        name: text(line.name),
        // i18n PR 4: the menu's Hindi / Marathi names (names only).
        translations: menuNameTranslations(line.translations),
        quantity: finite(line.quantity),
        basePrice: finite(line.basePrice),
        totalPrice: finite(line.totalPrice),
        status: text(line.status),
        modifiers,
      });
    });
}

/**
 * The bill as a customer sees it: the amounts printed on a receipt, plus the
 * coupon code. An **allowlist**, so the tax context, the coupon's terms and
 * id, the loyalty redemption record and anything added to `OrderPricing`
 * later stay staff-side.
 */
export function publicOrderPricing(pricing: unknown): Record<string, unknown> {
  const p =
    pricing && typeof pricing === 'object'
      ? (pricing as Record<string, unknown>)
      : {};
  const coupon =
    p.coupon && typeof p.coupon === 'object'
      ? text((p.coupon as Record<string, unknown>).code)
      : undefined;
  return defined({
    subtotal: finite(p.subtotal),
    discountAmount: finite(p.discountAmount),
    pointsDiscount: finite(p.pointsDiscount),
    serviceCharge: finite(p.serviceCharge),
    serviceChargeRate: finite(p.serviceChargeRate),
    taxRate: finite(p.taxRate),
    taxAmount: finite(p.taxAmount),
    deliveryFee: finite(p.deliveryFee),
    // CX5: the GST on the delivery fee (already inside taxAmount).
    deliveryFeeTax: finite(p.deliveryFeeTax),
    deliveryFeeTaxRate: finite(p.deliveryFeeTaxRate),
    // TAX-2: the GST already inside the menu prices (part of taxAmount).
    taxIncluded: p.taxInclusive === true ? finite(p.taxIncluded) : undefined,
    total: finite(p.total),
    coupon: coupon ? { code: coupon } : undefined,
  });
}

/**
 * Discounts on an order as its customer sees them: code, kind and amount.
 * An allowlist, so the coupon id and a staff discount's reason and approver
 * (`approvedBy`) stay staff-side.
 */
export function publicOrderDiscounts(discounts: unknown): unknown[] {
  if (!Array.isArray(discounts)) return [];
  return discounts
    .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object')
    .map((d) =>
      defined({
        code: text(d.code),
        type: text(d.type),
        amount: finite(d.amount),
        freeDelivery:
          typeof d.freeDelivery === 'boolean' ? d.freeDelivery : undefined,
      }),
    );
}
