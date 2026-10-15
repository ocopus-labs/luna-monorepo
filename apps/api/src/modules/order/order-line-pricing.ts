import {
  assertComboSellable as domainAssertComboSellable,
  priceSubmittedLines as domainPriceSubmittedLines,
  type PricedLine,
  type PricingMenu,
  type PricingMenuItem,
  type SubmittedLine,
} from '@ocopus/domain';
import { asHttpOrderItemErrors } from './order-modifier-validation';

/**
 * Server-side pricing of the lines a staff member submits (POS create, quote
 * and add-items). The pricing itself lives in `@ocopus/domain` since OFF-03a
 * (offline-write-brief §3.8) so a device prices a cart exactly as the server
 * does; this file keeps the API's 400 `ORDER_ITEM_INVALID` shape.
 *
 * Everything charged comes from the menu: the item's price and name, each
 * option's price and name. The submitted `basePrice` and option prices are
 * staleness checks only (a mismatch is a 400, never a silent re-price).
 */

export type {
  PricedLine,
  PricingMenu,
  PricingMenuItem,
  SubmittedLine,
} from '@ocopus/domain';

export function assertComboSellable(
  menuItem: PricingMenuItem,
  itemsById: ReadonlyMap<string, PricingMenuItem>,
  lineIndex?: number,
  allowUnavailable = false,
): void {
  asHttpOrderItemErrors(() =>
    domainAssertComboSellable(menuItem, itemsById, lineIndex, allowUnavailable),
  );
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
  return asHttpOrderItemErrors(() =>
    domainPriceSubmittedLines(menu, lines, options),
  );
}
