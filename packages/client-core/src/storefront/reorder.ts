import type { ReorderLine, ReorderResult, ReorderUnavailable } from './api';
import type { MenuItem, StoreMenu } from './model';

/**
 * "Order again" with a diff (CX4, plan §4.15): what the API re-resolved for
 * a past order, checked against the menu on this page, split into what goes
 * in the cart and what the guest should know first. Every price here is the
 * server's (`unitPrice` today, `previousUnitPrice` on the past order); the
 * cart is still priced by the quote. Pure, so the dialog's wording and the
 * cart lines are unit-tested.
 */
export interface ReorderPriceChange {
  readonly menuItemId: string;
  readonly name: string;
  readonly quantity: number;
  /** One unit on the past order. */
  readonly from: number;
  /** One unit today. */
  readonly to: number;
}

export interface ReorderDiff {
  /** Lines to put in the cart, each with today's menu item. */
  readonly add: readonly { readonly line: ReorderLine; readonly item: MenuItem }[];
  /** Lines whose price for one changed since the past order. */
  readonly priceChanges: readonly ReorderPriceChange[];
  /** Lines that come back without their past options (re-customise them). */
  readonly optionsChanged: readonly { readonly menuItemId: string; readonly name: string }[];
  /** What can't be ordered again (gone, or not on sale now). */
  readonly unavailable: readonly ReorderUnavailable[];
  /** Nothing to tell the guest: add straight away. */
  readonly clean: boolean;
}

export function reorderDiff(result: ReorderResult, menu: StoreMenu): ReorderDiff {
  const items = new Map(menu.categories.flatMap((c) => c.items).map((i) => [i.id, i]));
  const add: { line: ReorderLine; item: MenuItem }[] = [];
  const priceChanges: ReorderPriceChange[] = [];
  const optionsChanged: { menuItemId: string; name: string }[] = [];
  const unavailable: ReorderUnavailable[] = [...result.unavailable.filter((u) => u.name)];

  for (const line of result.items) {
    const item = items.get(line.menuItemId);
    // The page's menu can be a little older than the API's: the stricter wins.
    if (!item || !item.isAvailable) {
      unavailable.push({ name: item?.name ?? line.name, reason: item ? 'unavailable' : 'removed' });
      continue;
    }
    add.push({ line, item });
    if (line.optionsChanged) {
      optionsChanged.push({ menuItemId: line.menuItemId, name: item.name });
    } else if (line.priceChanged && line.previousUnitPrice !== null) {
      priceChanges.push({
        menuItemId: line.menuItemId,
        name: item.name,
        quantity: line.quantity,
        from: line.previousUnitPrice,
        to: line.unitPrice,
      });
    }
  }

  return {
    add,
    priceChanges,
    optionsChanged,
    unavailable,
    clean: priceChanges.length === 0 && optionsChanged.length === 0 && unavailable.length === 0,
  };
}
