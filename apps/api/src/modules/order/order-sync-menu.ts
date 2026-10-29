// CH-10: the CAT-4 sync-menu helpers (moved out of order.service.ts,
// unchanged; it re-exports `lineItemIds` and `syncMenuGaps`).
/** The menu item ids order lines name (for the CAT-4 pricing menu). */
export function lineItemIds(
  items: ReadonlyArray<{ menuItemId?: unknown }> | null | undefined,
): string[] {
  return [
    ...new Set(
      (items ?? []).flatMap((i) =>
        typeof i?.menuItemId === 'string' ? [i.menuItemId] : [],
      ),
    ),
  ];
}

/**
 * What a sync menu (today's pricing menu with R's copies merged in) lacks
 * against the full menu (CAT-4), looking only at R's copies (today's items
 * came with their components and categories): combo components they name
 * that it doesn't hold, and whether one names a category today's pricing
 * menu doesn't hold (then today's categories are read, so a category that
 * still exists keeps today's kitchen setting).
 */
type SyncMenuItem = {
  id: string;
  categoryId?: string;
  comboComponents?: ReadonlyArray<{ menuItemId: string }> | null;
};

export function syncMenuGaps(
  items: ReadonlyArray<SyncMenuItem>,
  current: {
    items: ReadonlyArray<object>;
    categories: ReadonlyArray<{ id: string }>;
  },
): { itemIds: string[]; categories: boolean } {
  const todays = new Set<object>(current.items);
  const fromBook = items.filter((i) => !todays.has(i));
  const have = new Set(items.map((i) => i.id));
  const missing = new Set<string>();
  for (const i of fromBook) {
    for (const c of i.comboComponents ?? []) {
      if (!have.has(c.menuItemId)) missing.add(c.menuItemId);
    }
  }
  const cats = new Set(current.categories.map((c) => c.id));
  return {
    itemIds: [...missing],
    categories: fromBook.some((i) => !!i.categoryId && !cats.has(i.categoryId)),
  };
}

export function dedupeById<T extends { id: string }>(list: readonly T[]): T[] {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}
