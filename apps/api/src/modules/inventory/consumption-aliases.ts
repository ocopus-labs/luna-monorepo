import type { Prisma } from '@prisma/client';
import { optionIdsOf } from 'src/lib/inventory';
import { loadItemAliases, type ItemAlias } from 'src/modules/catalog';

/**
 * ML-5 / CAT-8b: an order line can cite an item that was shared with all
 * locations or adopted into the brand after the order was taken (an open
 * order, an offline or hub sale synced later). Its recipes moved to the
 * brand item, so stock is resolved through the alias: the brand item and,
 * through the alias's option map, its options and variants.
 */

/** What a line consumes as: its own item and options, or its alias's. */
export interface ConsumptionTarget {
  menuItemId: string;
  variantId: string | null;
  optionIds: string[];
}

interface LineRef {
  menuItemId?: string | null;
  variantId?: string | null;
  modifiers?: unknown;
}

export function consumptionTargetOf(
  line: LineRef,
  aliases: ReadonlyMap<string, ItemAlias>,
): ConsumptionTarget {
  const own = optionIdsOf(line.modifiers, line.variantId);
  const alias = line.menuItemId ? aliases.get(line.menuItemId) : undefined;
  if (!alias) {
    return {
      menuItemId: line.menuItemId ?? '',
      variantId: line.variantId ?? null,
      optionIds: own,
    };
  }
  const map = (id: string) => alias.optionMap[id] ?? id;
  return {
    menuItemId: alias.itemId,
    variantId: line.variantId ? map(line.variantId) : null,
    optionIds: own.map(map),
  };
}

/**
 * The aliases of the lines' items that today's menu no longer has (one
 * statement, only when there is such a line; never on a plain sale).
 */
export async function aliasesForMissing(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  businessId: string,
  itemIds: readonly string[],
  known: ReadonlyMap<string, unknown>,
): Promise<Map<string, ItemAlias>> {
  const missing = itemIds.filter((id) => id && !known.has(id));
  if (!missing.length) return new Map();
  return loadItemAliases(tx, businessId, missing);
}
