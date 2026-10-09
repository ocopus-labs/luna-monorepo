import type { Logger } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import type { TaxService } from 'src/modules/tax/tax.service';
import {
  orderItemInvalid,
  resolveLineModifiers,
  type ModifierMenuGroup,
} from 'src/modules/order/order-modifier-validation';
import {
  assertComboSellable,
  type PricingMenuItem,
} from 'src/modules/order/order-line-pricing';
import {
  businessPricingSettings,
  lineTaxInfo,
  type TaxContext,
} from 'src/modules/tax/utils/order-pricing';
import { roundMoney } from 'src/lib/payments';
import type { OrderItem } from 'src/modules/order/interfaces';
import { inventorySettingsOf } from '@ocopus/domain';
import { stockStateKey } from 'src/lib/inventory';
import type {
  StockAvailabilityService,
  StockStateEntry,
} from 'src/modules/inventory/stock-availability.service';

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

export async function loadCustomerMenu(
  prisma: Pick<PrismaService, 'menuItem'>,
  restaurantId: string,
): Promise<CustomerMenuJson | null> {
  const menuData = await prisma.menuItem.findFirst({
    where: { restaurantId },
    orderBy: { createdAt: 'asc' },
    select: { categories: true },
  });
  const json: unknown = menuData?.categories ?? null;
  // The menu blob is untyped JSON; this is the one place it is given a shape.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
  return json as CustomerMenuJson | null;
}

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
    return {
      id: uuidv4(),
      menuItemId: line.menuItemId,
      name: menuItem.name,
      quantity: line.quantity,
      basePrice: menuItem.price,
      // Menu prices only: the item's and each resolved option's.
      totalPrice: roundMoney(
        (Number(menuItem.price) + resolved.unitPrice) * line.quantity,
      ),
      ...(resolved.modifiers && { modifiers: resolved.modifiers }),
      status: 'pending' as const,
      categoryId: menuItem.categoryId,
    };
  });

  return { orderItems, menuItemMap };
}

/**
 * The tax context for a business and each line's rate, written onto the
 * items. Prepared food is restaurant *service*, so the place of supply is the
 * restaurant's own location (intra-state CGST+SGST): no customer region.
 */
export async function applyCartTax(
  deps: { taxService: Pick<TaxService, 'getSettings'>; logger: Logger },
  restaurant: { id: string; settings: unknown },
  orderItems: OrderItem[],
  menuItemMap: Map<string, CartMenuItem>,
): Promise<TaxContext> {
  let taxContext: TaxContext = { mode: 'flat' };
  let regimeDefaultRate = 0;
  const flatRate = businessPricingSettings(restaurant.settings).taxRate;
  try {
    const taxSettings = await deps.taxService.getSettings(restaurant.id);
    if (taxSettings.enabled) {
      taxContext = {
        mode: 'regime',
        regime: taxSettings.regime,
        regionCode: taxSettings.regionCode,
      };
      regimeDefaultRate = taxSettings.defaultTaxRate;
    }
  } catch (err) {
    deps.logger.warn(`Tax calculation skipped: ${err}`);
  }
  for (const item of orderItems) {
    // Same rate source as POS: the regime when set, else settings.taxRate.
    const info = lineTaxInfo(taxContext, menuItemMap.get(item.menuItemId), {
      regimeDefaultRate,
      flatRate,
    });
    item.taxRate = info.taxRate;
    if (info.taxCode) item.taxCode = info.taxCode;
  }
  return taxContext;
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
  restaurantId: string,
  channel: 'qr' | 'online',
  orderItems: readonly OrderItem[],
  menuItemMap: ReadonlyMap<string, CartMenuItem>,
): Promise<void> {
  if (!gate) return;
  await gate.checkLines(
    restaurantId,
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

/**
 * Order lines as a customer sees them: without the stock snapshot (recipe
 * quantities and ingredient ids) or the staff-only stock flags.
 */
/** Line fields only staff see. */
const STAFF_LINE_FIELDS = [
  'stock',
  'stockOverride',
  'cancelledAfterPrep',
  'prepStartedAt',
] as const;

export function publicOrderItems(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((i: unknown) => {
    if (!i || typeof i !== 'object') return i;
    const line = { ...(i as Record<string, unknown>) };
    for (const k of STAFF_LINE_FIELDS) delete line[k];
    return line;
  });
}
