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
